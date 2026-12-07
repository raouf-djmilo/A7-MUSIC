use crate::color::extract_cover_palette_from_dynamic_image;
use crate::error::A7MediaError;
use crate::models::{CoverPalette, ResolvedCover};
use crate::storage::{strip_file_scheme, MediaStorage};
use futures_util::future::join_all;
use image::GenericImageView;
use reqwest::header::{ACCEPT, USER_AGENT};
use reqwest::Client;
use serde_json::Value;
use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::time::timeout;
use url::Url;

const ARTWORK_UA: &str =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const PROBE_TIMEOUT_MS: u64 = 3600;
const MAX_IMAGE_BYTES: usize = 6 * 1024 * 1024;
const COVER_CACHE_TTL_MS: i64 = 14 * 24 * 60 * 60 * 1000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_valid_yt_id(candidate: &str) -> bool {
    let bytes = candidate.as_bytes();
    bytes.len() == 11
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
}

pub fn extract_youtube_video_id(video_id: Option<&str>, thumbnail_url: &str) -> Option<String> {
    if let Some(raw) = video_id {
        let trimmed = raw.trim();
        if is_valid_yt_id(trimmed) {
            return Some(trimmed.to_string());
        }
    }

    let trimmed_url = thumbnail_url.trim();
    if trimmed_url.is_empty() {
        return None;
    }

    if let Ok(parsed) = Url::parse(trimmed_url) {
        if let Some(segments) = parsed.path_segments() {
            let segs: Vec<&str> = segments.collect();
            for win in segs.windows(2) {
                if (win[0] == "vi" || win[0] == "vi_webp") && is_valid_yt_id(win[1]) {
                    return Some(win[1].to_string());
                }
            }
        }
        for (k, v) in parsed.query_pairs() {
            if k == "v" && is_valid_yt_id(v.trim()) {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

pub fn canonical_cover_cache_key(
    video_id: Option<&str>,
    thumbnail_url: &str,
    title: &str,
    artist: &str,
) -> String {
    if let Some(vid) = extract_youtube_video_id(video_id, thumbnail_url) {
        return format!("yt:{vid}");
    }
    let clean_thumb = thumbnail_url.trim();
    if !clean_thumb.is_empty() {
        return format!("url:{clean_thumb}");
    }
    format!(
        "meta:{}|{}",
        title.trim().to_lowercase(),
        artist.trim().to_lowercase()
    )
}

fn strip_bracketed_noise(input: &str) -> String {
    let noise_keywords = [
        "official", "video", "audio", "lyric", "lyrics", "visualizer", "hd", "4k", "remaster",
        "remastered", "explicit", "live", "mv", "clip", "version", "prod", "topic",
    ];

    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '(' || ch == '[' {
            let close = if ch == '(' { ')' } else { ']' };
            if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == close) {
                let inner: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                let lower = inner.to_lowercase();
                if noise_keywords.iter().any(|kw| lower.contains(kw)) {
                    i += rel_end + 2;
                    continue;
                }
            }
        }
        out.push(ch);
        i += 1;
    }

    // Strip feat./ft. suffix
    let lower_out = out.to_lowercase();
    let trimmed_feat = if let Some(pos) = lower_out.find(" feat.") {
        &out[..pos]
    } else if let Some(pos) = lower_out.find(" ft.") {
        &out[..pos]
    } else {
        out.as_str()
    };

    trimmed_feat
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_placeholder_or_tiny(url: &str, width: u32, height: u32, byte_len: usize) -> bool {
    let lower = url.to_lowercase();
    if lower.contains("ytimg.com") || lower.contains("youtube.com") || lower.contains("127.0.0.1") {
        // YouTube's missing-thumb placeholder is 120x90 (~1.1KB).
        if url.contains("ytimg.com") || url.contains("youtube.com") {
            return width <= 160 || height <= 120 || byte_len < 2_500;
        }
    }
    width < 16 || height < 16 || byte_len < 64
}

#[derive(Clone)]
struct ProbeCandidate {
    url: String,
    source_kind: &'static str,
    priority: u8,
}

fn build_candidate_urls(video_id: Option<&str>, thumbnail_url: &str) -> Vec<ProbeCandidate> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut candidates: Vec<ProbeCandidate> = Vec::new();

    let mut push_unique = |url: String, source_kind: &'static str, priority: u8| {
        let trimmed = url.trim().to_string();
        if trimmed.is_empty()
            || !(trimmed.starts_with("http://") || trimmed.starts_with("https://"))
        {
            return;
        }
        if seen.insert(trimmed.clone()) {
            candidates.push(ProbeCandidate {
                url: trimmed,
                source_kind,
                priority,
            });
        }
    };

    if let Some(vid) = video_id {
        let is_yt_source = thumbnail_url.contains("ytimg.com") || thumbnail_url.contains("youtube.com");
        // Prefer direct URL first if it's a curated non-ytimg URL or high-res ytimg variant
        if !thumbnail_url.trim().is_empty() && !thumbnail_url.contains("/default.jpg") {
            let direct_prio = if is_yt_source { 3 } else { 6 };
            push_unique(
                thumbnail_url.to_string(),
                if is_yt_source { "youtube" } else { "direct" },
                direct_prio,
            );
        }
        push_unique(
            format!("https://i.ytimg.com/vi/{vid}/maxresdefault.jpg"),
            "youtube",
            5,
        );
        push_unique(
            format!("https://i.ytimg.com/vi/{vid}/hq720.jpg"),
            "youtube",
            4,
        );
        push_unique(
            format!("https://i.ytimg.com/vi/{vid}/sddefault.jpg"),
            "youtube",
            3,
        );
        push_unique(
            format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"),
            "youtube",
            2,
        );
        push_unique(
            format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg"),
            "youtube",
            1,
        );
    } else if !thumbnail_url.trim().is_empty() {
        push_unique(thumbnail_url.to_string(), "direct", 5);
    }

    candidates.truncate(5);
    candidates
}

async fn fetch_and_validate_candidate(
    client: &Client,
    url: &str,
) -> Option<(u32, u32, CoverPalette)> {
    let fut = async {
        let resp = client
            .get(url)
            .header(USER_AGENT, ARTWORK_UA)
            .header(ACCEPT, "image/jpeg,image/png,image/webp,image/*;q=0.8")
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }
        if let Some(len) = resp.content_length() {
            if len as usize > MAX_IMAGE_BYTES {
                return None;
            }
        }
        let bytes = resp.bytes().await.ok()?;
        if bytes.len() > MAX_IMAGE_BYTES {
            return None;
        }
        let img = image::load_from_memory(&bytes).ok()?;
        let (width, height) = img.dimensions();
        if is_placeholder_or_tiny(url, width, height, bytes.len()) {
            return None;
        }
        let palette = extract_cover_palette_from_dynamic_image(&img);
        Some((width, height, palette))
    };

    timeout(Duration::from_millis(PROBE_TIMEOUT_MS), fut)
        .await
        .ok()
        .flatten()
}

async fn lookup_itunes_cover(
    client: &Client,
    title: &str,
    artist: &str,
) -> Option<(String, u32, u32, CoverPalette)> {
    let clean_title = strip_bracketed_noise(title);
    if clean_title.trim().len() < 2 {
        return None;
    }

    let clean_artist = strip_bracketed_noise(artist);
    let ignore_artist = clean_artist.is_empty()
        || clean_artist.eq_ignore_ascii_case("unknown")
        || clean_artist.eq_ignore_ascii_case("unknown artist")
        || clean_artist.eq_ignore_ascii_case("various artists")
        || clean_artist.eq_ignore_ascii_case("a7 music");

    let mut queries = Vec::new();
    if !ignore_artist {
        queries.push(format!("{clean_artist} {clean_title}"));
    }
    queries.push(clean_title);

    for query in queries {
        let Ok(api_url) = Url::parse_with_params(
            "https://itunes.apple.com/search",
            &[
                ("term", query.as_str()),
                ("media", "music"),
                ("entity", "song"),
                ("limit", "3"),
            ],
        ) else {
            continue;
        };

        let res = timeout(Duration::from_millis(PROBE_TIMEOUT_MS), async {
            let resp = client
                .get(api_url)
                .header(USER_AGENT, ARTWORK_UA)
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let body = resp.bytes().await.ok()?;
            let parsed: Value = serde_json::from_slice(&body).ok()?;
            let results = parsed.get("results")?.as_array()?;
            for item in results {
                let Some(art100) = item.get("artworkUrl100").and_then(|v| v.as_str()) else {
                    continue;
                };
                let hi_res = art100.replace("100x100bb", "600x600bb");
                if let Some((w, h, palette)) = fetch_and_validate_candidate(client, &hi_res).await {
                    return Some((hi_res, w, h, palette));
                }
            }
            None
        })
        .await
        .ok()
        .flatten();

        if res.is_some() {
            return res;
        }
    }

    None
}

fn persist_cover_and_palette(
    storage: &MediaStorage,
    cover: &ResolvedCover,
) {
    let ts = now_ms();
    let _ = storage.save_resolved_cover(cover, ts);
    if let Some(ref pal) = cover.palette {
        let _ = storage.save_cover_palette(&cover.cache_key, pal, ts);
        if !cover.resolved_url.is_empty() {
            let _ = storage.save_cover_palette(&cover.resolved_url, pal, ts);
        }
    }
}

pub async fn resolve_smart_cover_async(
    storage: &MediaStorage,
    client: &Client,
    video_id: Option<String>,
    thumbnail_url: String,
    title: String,
    artist: String,
) -> Result<ResolvedCover, A7MediaError> {
    let extracted_vid = extract_youtube_video_id(video_id.as_deref(), &thumbnail_url);
    let cache_key =
        canonical_cover_cache_key(extracted_vid.as_deref(), &thumbnail_url, &title, &artist);

    // 1. Instant SQLite cache hit (< 0.1ms)
    if let Ok(Some((mut cached, updated_at_ms))) = storage.get_resolved_cover(&cache_key) {
        let is_local = cached.source_kind == "local" || cached.resolved_url.starts_with("file://");
        let fresh = (now_ms() - updated_at_ms).abs() < COVER_CACHE_TTL_MS;
        let local_valid = !is_local
            || Path::new(&strip_file_scheme(&cached.resolved_url)).exists();

        if local_valid && (is_local || fresh) && !cached.resolved_url.is_empty() {
            if cached.palette.is_none() {
                cached.palette = storage
                    .get_cover_palette(&cache_key)
                    .ok()
                    .flatten()
                    .or_else(|| storage.get_cover_palette(&cached.resolved_url).ok().flatten());
            }
            return Ok(cached);
        }
    }

    // 2. Offline downloaded artwork fast-path (< 0.5ms)
    if let Some(ref vid) = extracted_vid {
        if let Ok(Some(track)) = storage.get_track(vid) {
            if !track.artwork_local_path.is_empty() && Path::new(&track.artwork_local_path).exists()
            {
                if let Ok(bytes) = std::fs::read(&track.artwork_local_path) {
                    if let Ok(img) = image::load_from_memory(&bytes) {
                        let (w, h) = img.dimensions();
                        let palette = extract_cover_palette_from_dynamic_image(&img);
                        let local_uri = if track.artwork_local_path.starts_with("file://") {
                            track.artwork_local_path
                        } else {
                            format!("file://{}", track.artwork_local_path)
                        };
                        let resolved = ResolvedCover {
                            cache_key,
                            resolved_url: local_uri,
                            source_kind: "local".to_string(),
                            width: w,
                            height: h,
                            palette: Some(palette),
                        };
                        persist_cover_and_palette(storage, &resolved);
                        return Ok(resolved);
                    }
                }
            }
        }
    }

    // 3. Direct local file source passed in thumbnail_url
    if thumbnail_url.trim().starts_with("file://") || thumbnail_url.trim().starts_with('/') {
        let clean_path = strip_file_scheme(&thumbnail_url);
        if !clean_path.is_empty() && Path::new(&clean_path).exists() {
            if let Ok(bytes) = std::fs::read(&clean_path) {
                if let Ok(img) = image::load_from_memory(&bytes) {
                    let (w, h) = img.dimensions();
                    let palette = extract_cover_palette_from_dynamic_image(&img);
                    let resolved = ResolvedCover {
                        cache_key,
                        resolved_url: format!("file://{clean_path}"),
                        source_kind: "local".to_string(),
                        width: w,
                        height: h,
                        palette: Some(palette),
                    };
                    persist_cover_and_palette(storage, &resolved);
                    return Ok(resolved);
                }
            }
        }
    }

    // 4. Parallel HTTP/2 verification across YouTube / Direct candidates
    let candidates = build_candidate_urls(extracted_vid.as_deref(), &thumbnail_url);
    if !candidates.is_empty() {
        let probe_futs = candidates.iter().map(|c| async move {
            let res = fetch_and_validate_candidate(client, &c.url).await;
            (c.clone(), res)
        });
        let outcomes = join_all(probe_futs).await;

        let mut best: Option<(ProbeCandidate, u32, u32, CoverPalette)> = None;
        for (cand, res) in outcomes {
            let Some((w, h, palette)) = res else {
                continue;
            };
            let area = (w as u64) * (h as u64);
            let replace = match &best {
                None => true,
                Some((prev_cand, pw, ph, _)) => {
                    let prev_area = (*pw as u64) * (*ph as u64);
                    area > prev_area || (area == prev_area && cand.priority > prev_cand.priority)
                }
            };
            if replace {
                best = Some((cand, w, h, palette));
            }
        }

        if let Some((winner, w, h, palette)) = best {
            let resolved = ResolvedCover {
                cache_key,
                resolved_url: winner.url,
                source_kind: winner.source_kind.to_string(),
                width: w,
                height: h,
                palette: Some(palette),
            };
            persist_cover_and_palette(storage, &resolved);
            return Ok(resolved);
        }
    }

    // 5. Resilient fallback: iTunes Music artwork lookup (for unofficial/missing covers)
    if let Some((itunes_url, w, h, palette)) = lookup_itunes_cover(client, &title, &artist).await {
        let resolved = ResolvedCover {
            cache_key,
            resolved_url: itunes_url,
            source_kind: "itunes".to_string(),
            width: w,
            height: h,
            palette: Some(palette),
        };
        persist_cover_and_palette(storage, &resolved);
        return Ok(resolved);
    }

    // Never cache empty failure so reconnecting/retrying can resolve later
    Ok(ResolvedCover {
        cache_key,
        resolved_url: String::new(),
        source_kind: "none".to_string(),
        width: 0,
        height: 0,
        palette: None,
    })
}
