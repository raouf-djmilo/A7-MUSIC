use crate::error::A7MediaError;
use crate::models::ProxyStreamRegistration;
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE};
use reqwest::Client;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, RwLock};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::runtime::Handle;

const MAX_REGISTERED_STREAMS: usize = 64;
const HEAD_CACHE_BYTES: usize = 256 * 1024;
const MAX_STREAM_RECONNECTS: usize = 2;

#[derive(Clone)]
struct RegisteredStream {
    upstream_url: String,
    headers: HashMap<String, String>,
    mime_type: String,
    total_length: Option<u64>,
    head_cache: Option<Arc<Vec<u8>>>,
}

#[derive(Default)]
struct ProxyRegistry {
    entries: HashMap<String, RegisteredStream>,
    order: VecDeque<String>,
}

impl ProxyRegistry {
    fn insert(&mut self, id: String, entry: RegisteredStream) {
        if !self.entries.contains_key(&id) {
            self.order.push_back(id.clone());
            while self.order.len() > MAX_REGISTERED_STREAMS {
                if let Some(oldest) = self.order.pop_front() {
                    self.entries.remove(&oldest);
                }
            }
        }
        self.entries.insert(id, entry);
    }
}

pub struct LocalStreamProxy {
    port: u16,
    registry: Arc<RwLock<ProxyRegistry>>,
    client: Client,
    runtime: Handle,
}

impl LocalStreamProxy {
    pub fn start(runtime: &Handle, client: Client) -> Result<Self, A7MediaError> {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0")?;
        std_listener.set_nonblocking(true)?;
        let port = std_listener.local_addr()?.port();
        let registry = Arc::new(RwLock::new(ProxyRegistry::default()));
        let registry_clone = Arc::clone(&registry);
        let client_clone = client.clone();

        runtime.spawn(async move {
            let Ok(listener) = TcpListener::from_std(std_listener) else {
                return;
            };
            loop {
                match listener.accept().await {
                    Ok((socket, _)) => {
                        let reg = Arc::clone(&registry_clone);
                        let cli = client_clone.clone();
                        tokio::spawn(async move {
                            let _ = handle_connection(socket, reg, cli).await;
                        });
                    }
                    Err(_) => {
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                }
            }
        });

        Ok(Self {
            port,
            registry,
            client,
            runtime: runtime.clone(),
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn register(&self, reg: ProxyStreamRegistration) -> Result<String, A7MediaError> {
        if reg.stream_id.trim().is_empty() || reg.upstream_url.trim().is_empty() {
            return Err(A7MediaError::InvalidInput {
                message: "stream_id and upstream_url are required".to_string(),
            });
        }
        let clean_id = sanitize_stream_id(&reg.stream_id);
        let mime = if reg.mime_type.trim().is_empty() {
            "audio/mp4".to_string()
        } else {
            reg.mime_type
        };

        let mut guard = self.registry.write().map_err(|_| A7MediaError::Io {
            message: "Proxy registry lock poisoned".to_string(),
        })?;
        guard.insert(
            clean_id.clone(),
            RegisteredStream {
                upstream_url: reg.upstream_url,
                headers: reg.headers,
                mime_type: mime,
                total_length: reg.content_length_hint,
                head_cache: None,
            },
        );
        Ok(format!("http://127.0.0.1:{}/stream/{}", self.port, clean_id))
    }

    /// Asynchronously pre-warms the first 256 KB of a registered stream so AVPlayer transitions
    /// (next track in background or instant play) hit warm RAM in 0ms.
    pub fn prefetch_head(&self, stream_id: &str) {
        let clean_id = sanitize_stream_id(stream_id);
        let entry = {
            let Ok(guard) = self.registry.read() else {
                return;
            };
            guard.entries.get(&clean_id).cloned()
        };
        let Some(entry) = entry else { return };
        if entry.head_cache.is_some() {
            return;
        }

        let registry = Arc::clone(&self.registry);
        let client = self.client.clone();
        self.runtime.spawn(async move {
            let mut req_headers = build_upstream_headers(&entry.headers);
            let range_val = format!("bytes=0-{}", HEAD_CACHE_BYTES - 1);
            if let Ok(hv) = HeaderValue::from_str(&range_val) {
                req_headers.insert(RANGE, hv);
            }
            let Ok(resp) = client.get(&entry.upstream_url).headers(req_headers).send().await else {
                return;
            };
            if !resp.status().is_success() && resp.status().as_u16() != 206 {
                return;
            }
            let total = resp
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_total_from_content_range)
                .or_else(|| {
                    if resp.status().as_u16() == 200 {
                        resp.content_length()
                    } else {
                        None
                    }
                });
            let mut buf = Vec::with_capacity(HEAD_CACHE_BYTES.min(65536));
            let mut stream = resp.bytes_stream();
            while let Some(Ok(chunk)) = stream.next().await {
                let take = (HEAD_CACHE_BYTES - buf.len()).min(chunk.len());
                buf.extend_from_slice(&chunk[..take]);
                if buf.len() >= HEAD_CACHE_BYTES {
                    break;
                }
            }
            if !buf.is_empty() {
                if let Ok(mut guard) = registry.write() {
                    if let Some(item) = guard.entries.get_mut(&clean_id) {
                        if total.is_some() {
                            item.total_length = total;
                        }
                        item.head_cache = Some(Arc::new(buf));
                    }
                }
            }
        });
    }

    pub fn unregister(&self, stream_id: &str) {
        let clean_id = sanitize_stream_id(stream_id);
        if let Ok(mut guard) = self.registry.write() {
            guard.entries.remove(&clean_id);
        }
    }
}

fn sanitize_stream_id(raw: &str) -> String {
    raw.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect()
}

fn build_upstream_headers(headers_map: &HashMap<String, String>) -> HeaderMap {
    let mut req_headers = HeaderMap::new();
    for (k, v) in headers_map {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            req_headers.insert(name, val);
        }
    }
    req_headers
}

async fn handle_connection(
    socket: TcpStream,
    registry: Arc<RwLock<ProxyRegistry>>,
    client: Client,
) -> std::io::Result<()> {
    let _ = socket.set_nodelay(true);
    let (read_half, mut write_half) = socket.into_split();
    let mut reader = BufReader::new(read_half);

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return write_simple_status(&mut write_half, "400 Bad Request", b"Bad Request").await;
    }
    let method = parts[0].to_ascii_uppercase();
    let path = parts[1].split('?').next().unwrap_or("");

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_header = Some(v.trim().to_string());
            }
        }
    }

    let Some(stream_id) = path.strip_prefix("/stream/") else {
        return write_simple_status(&mut write_half, "404 Not Found", b"Not Found").await;
    };
    let clean_id = sanitize_stream_id(stream_id);

    let entry = {
        let guard = registry.read().ok();
        guard.and_then(|g| g.entries.get(&clean_id).cloned())
    };
    let Some(entry) = entry else {
        return write_simple_status(&mut write_half, "404 Not Found", b"Stream Not Registered").await;
    };

    // Fast path: serve AVPlayer tiny Range probes directly from warm RAM cache
    if let (Some(ref head), Some(total), Some(ref rh)) = (&entry.head_cache, entry.total_length, &range_header) {
        if let Some((start, end)) = parse_byte_range(rh, total) {
            if (end as usize) < head.len() && start <= end {
                let slice = &head[start as usize..=end as usize];
                let resp_headers = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    entry.mime_type,
                    start,
                    end,
                    total,
                    slice.len()
                );
                write_half.write_all(resp_headers.as_bytes()).await?;
                if method != "HEAD" {
                    write_half.write_all(slice).await?;
                }
                write_half.flush().await?;
                return Ok(());
            }
        }
    }

    let mut req_headers = build_upstream_headers(&entry.headers);
    if let Some(ref rh) = range_header {
        if let Ok(val) = HeaderValue::from_str(rh) {
            req_headers.insert(RANGE, val);
        }
    }

    let req_builder = if method == "HEAD" {
        client.head(&entry.upstream_url)
    } else {
        client.get(&entry.upstream_url)
    };

    let resp = match req_builder.headers(req_headers.clone()).send().await {
        Ok(r) => r,
        Err(_) => {
            let retry_builder = if method == "HEAD" {
                client.head(&entry.upstream_url)
            } else {
                client.get(&entry.upstream_url)
            };
            match retry_builder.headers(req_headers).send().await {
                Ok(r) => r,
                Err(_) => {
                    return write_simple_status(&mut write_half, "502 Bad Gateway", b"Upstream Unavailable").await;
                }
            }
        }
    };

    let status = resp.status();
    if !status.is_success() && status.as_u16() != 206 {
        return write_simple_status(&mut write_half, "502 Bad Gateway", b"Upstream Rejected").await;
    }

    let resp_mime = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.is_empty())
        .unwrap_or(&entry.mime_type)
        .to_string();

    let content_range = resp
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let content_length = resp
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok());

    let discovered_total = content_range
        .as_deref()
        .and_then(parse_total_from_content_range)
        .or_else(|| {
            if status.as_u16() == 200 {
                content_length
            } else {
                None
            }
        });

    let requested_start = range_header
        .as_deref()
        .and_then(|rh| parse_range_start(rh))
        .unwrap_or(0);
    let requested_end_opt = range_header
        .as_deref()
        .and_then(|rh| parse_range_end(rh));

    let status_line = if status.as_u16() == 206 {
        "HTTP/1.1 206 Partial Content"
    } else {
        "HTTP/1.1 200 OK"
    };

    let mut header_block = format!(
        "{status_line}\r\nContent-Type: {resp_mime}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n"
    );
    if let Some(ref cr) = content_range {
        header_block.push_str(&format!("Content-Range: {cr}\r\n"));
    }
    if let Some(cl) = content_length {
        header_block.push_str(&format!("Content-Length: {cl}\r\n"));
    }
    header_block.push_str("\r\n");

    write_half.write_all(header_block.as_bytes()).await?;
    if method == "HEAD" {
        write_half.flush().await?;
        return Ok(());
    }

    let should_populate_head_cache = entry.head_cache.is_none() && requested_start == 0;
    let mut head_buf: Vec<u8> = if should_populate_head_cache {
        Vec::with_capacity(HEAD_CACHE_BYTES.min(65536))
    } else {
        Vec::new()
    };

    let mut bytes_sent: u64 = 0;
    let mut reconnect_attempts = 0usize;
    let mut current_resp = resp;

    loop {
        let mut upstream_dropped = false;
        let mut stream = current_resp.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            match chunk_res {
                Ok(chunk) => {
                    if should_populate_head_cache && head_buf.len() < HEAD_CACHE_BYTES {
                        let take = (HEAD_CACHE_BYTES - head_buf.len()).min(chunk.len());
                        head_buf.extend_from_slice(&chunk[..take]);
                    }
                    if write_half.write_all(&chunk).await.is_err() {
                        // AVPlayer closed connection (normal after seek or pause)
                        upstream_dropped = false;
                        reconnect_attempts = MAX_STREAM_RECONNECTS;
                        break;
                    }
                    bytes_sent += chunk.len() as u64;
                }
                Err(_) => {
                    upstream_dropped = true;
                    break;
                }
            }
        }

        if !upstream_dropped || reconnect_attempts >= MAX_STREAM_RECONNECTS {
            break;
        }
        if let Some(expected_len) = content_length {
            if bytes_sent >= expected_len {
                break;
            }
        }

        // Transparently resume upstream from exact byte offset so AVPlayer sees zero interruption
        reconnect_attempts += 1;
        let resume_start = requested_start + bytes_sent;
        let resume_range = match requested_end_opt {
            Some(end) if end >= resume_start => format!("bytes={resume_start}-{end}"),
            _ => format!("bytes={resume_start}-"),
        };
        let mut resume_headers = build_upstream_headers(&entry.headers);
        if let Ok(val) = HeaderValue::from_str(&resume_range) {
            resume_headers.insert(RANGE, val);
        }
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        match client.get(&entry.upstream_url).headers(resume_headers).send().await {
            Ok(next_resp) if next_resp.status().is_success() || next_resp.status().as_u16() == 206 => {
                current_resp = next_resp;
            }
            _ => break,
        }
    }

    let _ = write_half.flush().await;

    if should_populate_head_cache && !head_buf.is_empty() {
        if let Ok(mut guard) = registry.write() {
            if let Some(item) = guard.entries.get_mut(&clean_id) {
                if discovered_total.is_some() {
                    item.total_length = discovered_total;
                }
                item.head_cache = Some(Arc::new(head_buf));
            }
        }
    }

    Ok(())
}

async fn write_simple_status(
    write_half: &mut tokio::net::tcp::OwnedWriteHalf,
    status: &str,
    body: &[u8],
) -> std::io::Result<()> {
    let hdr = format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    write_half.write_all(hdr.as_bytes()).await?;
    write_half.write_all(body).await?;
    write_half.flush().await
}

fn parse_range_start(header: &str) -> Option<u64> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let (start_s, _) = spec.split_once('-')?;
    start_s.trim().parse().ok()
}

fn parse_range_end(header: &str) -> Option<u64> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let (_, end_s) = spec.split_once('-')?;
    let t = end_s.trim();
    if t.is_empty() {
        None
    } else {
        t.parse().ok()
    }
}

fn parse_byte_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let start = parse_range_start(header)?;
    let end = parse_range_end(header)
        .unwrap_or_else(|| total.saturating_sub(1))
        .min(total.saturating_sub(1));
    if start <= end && start < total {
        Some((start, end))
    } else {
        None
    }
}

fn parse_total_from_content_range(cr: &str) -> Option<u64> {
    let (_, total_part) = cr.split_once('/')?;
    total_part.trim().parse::<u64>().ok()
}
