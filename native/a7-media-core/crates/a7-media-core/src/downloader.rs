use crate::analyzer::inspect_and_analyze;
use crate::color::extract_cover_palette_from_bytes;
use crate::error::A7MediaError;
use crate::inspector::inspect_media_file;
use crate::metadata::embed_tags_and_cover;
use crate::models::{
    AudioAnalysis, DownloadProgressEvent, DownloadRequest, EngineResourceState, StoredTrack,
    StreamCandidate,
};
use crate::storage::{strip_file_scheme, MediaStorage};
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, RANGE, USER_AGENT};
use reqwest::Client;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncSeekExt, AsyncWriteExt, BufWriter};
use tokio::runtime::Handle;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use url::Url;

const DEFAULT_USER_AGENT: &str =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const WRITE_BUFFER_BYTES: usize = 64 * 1024;
const PROGRESS_MIN_DELTA: f64 = 0.01;
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(120);

pub trait ProgressSink: Send + Sync {
    fn on_progress(&self, event: DownloadProgressEvent);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum InterruptReason {
    None,
    Pause,
    Cancel,
}

struct ActiveJobHandle {
    token: CancellationToken,
    reason: Arc<Mutex<InterruptReason>>,
}

pub struct DownloadEngine {
    storage: Arc<MediaStorage>,
    client: Client,
    runtime: Handle,
    normal_semaphore: Arc<Semaphore>,
    throttled_semaphore: Arc<Semaphore>,
    resource_state: Arc<RwLock<EngineResourceState>>,
    active_jobs: Arc<Mutex<HashMap<String, ActiveJobHandle>>>,
}

impl DownloadEngine {
    pub fn new(storage: Arc<MediaStorage>, client: Client, runtime: Handle) -> Self {
        Self {
            storage,
            client,
            runtime,
            normal_semaphore: Arc::new(Semaphore::new(2)),
            throttled_semaphore: Arc::new(Semaphore::new(1)),
            resource_state: Arc::new(RwLock::new(EngineResourceState {
                low_power_mode: false,
                thermal_level: 0,
                in_background: false,
            })),
            active_jobs: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn update_resource_state(&self, state: EngineResourceState) {
        if let Ok(mut guard) = self.resource_state.write() {
            *guard = state;
        }
    }

    pub fn current_resource_state(&self) -> EngineResourceState {
        self.resource_state
            .read()
            .map(|g| g.clone())
            .unwrap_or(EngineResourceState {
                low_power_mode: false,
                thermal_level: 0,
                in_background: false,
            })
    }

    pub fn pause_download(&self, video_id: &str) -> bool {
        if let Ok(guard) = self.active_jobs.lock() {
            if let Some(handle) = guard.get(video_id) {
                if let Ok(mut reason) = handle.reason.lock() {
                    *reason = InterruptReason::Pause;
                }
                handle.token.cancel();
                return true;
            }
        }
        false
    }

    pub fn cancel_download(&self, video_id: &str) -> bool {
        let mut signalled = false;
        if let Ok(guard) = self.active_jobs.lock() {
            if let Some(handle) = guard.get(video_id) {
                if let Ok(mut reason) = handle.reason.lock() {
                    *reason = InterruptReason::Cancel;
                }
                handle.token.cancel();
                signalled = true;
            }
        }
        let clean_id = sanitize_id(video_id);
        let _ = std::fs::remove_file(self.storage.tmp_dir().join(format!("{clean_id}.audio.part")));
        let _ = std::fs::remove_file(self.storage.tmp_dir().join(format!("{clean_id}.video.part")));
        let _ = self.storage.remove_job(video_id);
        signalled
    }

    pub fn start_download(
        &self,
        request: DownloadRequest,
        sink: Option<Arc<dyn ProgressSink>>,
    ) -> Result<StoredTrack, A7MediaError> {
        let video_id = request.video_id.trim().to_string();
        if video_id.is_empty() {
            return Err(A7MediaError::InvalidInput {
                message: "video_id is required".to_string(),
            });
        }

        let token = CancellationToken::new();
        let reason = Arc::new(Mutex::new(InterruptReason::None));
        {
            let mut guard = self.active_jobs.lock().map_err(|_| A7MediaError::Io {
                message: "Active job map lock poisoned".to_string(),
            })?;
            if guard.contains_key(&video_id) {
                return Err(A7MediaError::InvalidInput {
                    message: format!("Download already active for {video_id}"),
                });
            }
            guard.insert(
                video_id.clone(),
                ActiveJobHandle {
                    token: token.clone(),
                    reason: Arc::clone(&reason),
                },
            );
        }

        let res = self.runtime.block_on(self.execute_download(
            request,
            token,
            Arc::clone(&reason),
            sink,
        ));

        if let Ok(mut guard) = self.active_jobs.lock() {
            guard.remove(&video_id);
        }
        res
    }

    async fn execute_download(
        &self,
        request: DownloadRequest,
        token: CancellationToken,
        reason: Arc<Mutex<InterruptReason>>,
        sink: Option<Arc<dyn ProgressSink>>,
    ) -> Result<StoredTrack, A7MediaError> {
        let video_id = request.video_id.trim().to_string();
        let clean_id = sanitize_id(&video_id);

        let res_state = self.current_resource_state();
        let is_constrained = res_state.low_power_mode || res_state.thermal_level >= 2;
        let _permit = if is_constrained {
            self.throttled_semaphore
                .acquire()
                .await
                .map_err(|_| A7MediaError::Cancelled)?
        } else {
            self.normal_semaphore
                .acquire()
                .await
                .map_err(|_| A7MediaError::Cancelled)?
        };

        let existing = self.storage.get_track(&video_id)?;
        let need_audio = (request.mode == "audio" || request.mode == "full")
            && existing
                .as_ref()
                .map(|t| t.audio_local_path.is_empty() || !Path::new(&t.audio_local_path).exists())
                .unwrap_or(true);
        let need_video = (request.mode == "video" || request.mode == "full")
            && existing
                .as_ref()
                .and_then(|t| t.video_local_path.as_ref())
                .map(|p| !Path::new(p).exists())
                .unwrap_or(true);

        let mut reporter = ThrottledReporter::new(
            video_id.clone(),
            request.mode.clone(),
            sink.clone(),
            Arc::clone(&self.resource_state),
        );
        reporter.emit("downloading", 0.05, 0, 0, None, true);

        // Fetch / preserve local artwork bytes in parallel so we can both save file & embed into audio tag
        let art_path_target = self.storage.tracks_dir().join(format!("{clean_id}_art.jpg"));
        let existing_art_valid = request
            .existing_artwork_path
            .as_deref()
            .map(strip_file_scheme)
            .filter(|p| !p.is_empty() && Path::new(p).exists())
            .or_else(|| {
                existing
                    .as_ref()
                    .map(|t| t.artwork_local_path.clone())
                    .filter(|p| !p.is_empty() && Path::new(p).exists())
            });

        let art_url_opt = request
            .artwork_url
            .clone()
            .filter(|u| u.starts_with("http"))
            .or_else(|| {
                if request.thumbnail_url.starts_with("http") {
                    Some(request.thumbnail_url.clone())
                } else {
                    None
                }
            });

        let art_handle = tokio::spawn(fetch_or_load_artwork(
            self.client.clone(),
            existing_art_valid.clone(),
            art_url_opt,
            art_path_target.clone(),
        ));

        let mut audio_local_path = existing
            .as_ref()
            .map(|t| t.audio_local_path.clone())
            .unwrap_or_default();
        let mut video_local_path = existing
            .as_ref()
            .and_then(|t| t.video_local_path.clone());
        let mut audio_size_bytes = existing.as_ref().map(|t| t.audio_size_bytes).unwrap_or(0);
        let mut video_size_bytes = existing.as_ref().map(|t| t.video_size_bytes).unwrap_or(0);
        let mut video_quality_label = existing
            .as_ref()
            .and_then(|t| t.video_quality_label.clone())
            .or_else(|| request.video_quality_label_hint.clone());
        let bitrate_label = request
            .bitrate_label_hint
            .clone()
            .or_else(|| existing.as_ref().map(|t| t.bitrate_label.clone()))
            .unwrap_or_else(|| "AAC Master".to_string());

        let request_json = serde_json::to_string(&request).unwrap_or_default();

        // Check if existing audio-only `_aud.mp4` can be promoted instantaneously when upgrading to video/full
        if !need_audio && need_video && audio_local_path.ends_with("_aud.mp4") {
            let promoted_video = self.storage.tracks_dir().join(format!("{clean_id}.mp4"));
            let _ = std::fs::remove_file(&promoted_video);
            std::fs::rename(&audio_local_path, &promoted_video)?;
            let insp = inspect_media_file(&promoted_video)?;
            audio_local_path = promoted_video.to_string_lossy().to_string();
            video_local_path = Some(audio_local_path.clone());
            audio_size_bytes = 0;
            video_size_bytes = insp.file_size_bytes;
            if video_quality_label.is_none() {
                video_quality_label = Some("360p MP4".to_string());
            }
        } else {
            // Download Audio if needed
            if need_audio {
                if request.audio_candidates.is_empty() {
                    return Err(A7MediaError::InvalidInput {
                        message: "No audio candidates provided".to_string(),
                    });
                }
                let aud_start = 0.06;
                let aud_end = if need_video { 0.48 } else { 0.90 };
                let temp_part = self.storage.tmp_dir().join(format!("{clean_id}.audio.part"));

                let res = self
                    .download_candidates(
                        &video_id,
                        &request_json,
                        &request.audio_candidates,
                        &temp_part,
                        "audio",
                        &token,
                        &reason,
                        |ratio, written, total| {
                            let scaled = aud_start + ratio * (aud_end - aud_start);
                            reporter.emit("downloading", scaled, written, total, None, false);
                        },
                    )
                    .await?;

                // Validate container with symphonia before atomic move
                let ext = if res.resolved_ext == "mp4" {
                    "_aud.mp4".to_string()
                } else {
                    format!(".{}", res.resolved_ext)
                };
                let target_audio = self.storage.tracks_dir().join(format!("{clean_id}{ext}"));
                let _ = inspect_media_file(&temp_part)?;

                for old_ext in [".m4a", ".mp3", "_aud.mp4"] {
                    let candidate_old = self.storage.tracks_dir().join(format!("{clean_id}{old_ext}"));
                    if candidate_old != target_audio {
                        let _ = std::fs::remove_file(candidate_old);
                    }
                }
                let _ = std::fs::remove_file(&target_audio);
                std::fs::rename(&temp_part, &target_audio)?;

                audio_local_path = target_audio.to_string_lossy().to_string();
                audio_size_bytes = std::fs::metadata(&target_audio)?.len();
            }

            // Download Video if needed
            if need_video {
                if request.video_candidates.is_empty() {
                    return Err(A7MediaError::InvalidInput {
                        message: "No video candidates provided".to_string(),
                    });
                }
                let vid_start = if need_audio { 0.50 } else { 0.08 };
                let vid_end = 0.90;
                let temp_part = self.storage.tmp_dir().join(format!("{clean_id}.video.part"));

                let res = self
                    .download_candidates(
                        &video_id,
                        &request_json,
                        &request.video_candidates,
                        &temp_part,
                        "video",
                        &token,
                        &reason,
                        |ratio, written, total| {
                            let scaled = vid_start + ratio * (vid_end - vid_start);
                            reporter.emit("downloading", scaled, written, total, None, false);
                        },
                    )
                    .await?;

                let target_video = self.storage.tracks_dir().join(format!("{clean_id}.mp4"));
                let _ = inspect_media_file(&temp_part)?;
                let _ = std::fs::remove_file(&target_video);
                std::fs::rename(&temp_part, &target_video)?;

                video_local_path = Some(target_video.to_string_lossy().to_string());
                video_size_bytes = std::fs::metadata(&target_video)?.len();
                if res.quality_label.is_some() {
                    video_quality_label = res.quality_label;
                }
                if audio_local_path.is_empty() && request.mode == "full" {
                    audio_local_path = target_video.to_string_lossy().to_string();
                    audio_size_bytes = 0;
                }
            }
        }

        let (resolved_art_path, cover_bytes_opt) = art_handle.await.unwrap_or((String::new(), None));
        if let Some(ref bytes) = cover_bytes_opt {
            if let Ok(pal) = extract_cover_palette_from_bytes(bytes) {
                let cache_id = format!("vid_{clean_id}");
                let _ = self.storage.save_cover_palette(&cache_id, &pal, now_ms());
                if !resolved_art_path.is_empty() {
                    let _ = self.storage.save_cover_palette(&resolved_art_path, &pal, now_ms());
                }
            }
        }
        reporter.emit("analyzing", 0.93, 0, 0, None, true);

        // Tag & Embed Cover Art into audio file (best-effort without aborting valid playback)
        let primary_media_for_analysis = if !audio_local_path.is_empty() {
            audio_local_path.clone()
        } else {
            video_local_path.clone().unwrap_or_default()
        };

        if !audio_local_path.is_empty() && !audio_local_path.ends_with(".mp4") {
            let _ = embed_tags_and_cover(
                Path::new(&audio_local_path),
                &request.title,
                &request.artist,
                request.album.as_deref(),
                cover_bytes_opt.as_deref(),
            );
            if let Ok(meta) = std::fs::metadata(&audio_local_path) {
                audio_size_bytes = meta.len();
            }
        }

        // Single-Pass Inspection + Waveform + LUFS Loudness Analysis
        let skip_heavy = self.current_resource_state().low_power_mode
            || self.current_resource_state().thermal_level >= 2;

        let analysis: AudioAnalysis = if !primary_media_for_analysis.is_empty() {
            let p = PathBuf::from(&primary_media_for_analysis);
            tokio::task::spawn_blocking(move || inspect_and_analyze(&p, 96, skip_heavy))
                .await
                .map_err(|e| A7MediaError::Io {
                    message: format!("Analysis task join error: {e}"),
                })?
                .unwrap_or_else(|_| fallback_analysis(request.duration_hint_ms))
        } else {
            fallback_analysis(request.duration_hint_ms)
        };

        let resolved_mode = match (!audio_local_path.is_empty(), video_local_path.is_some()) {
            (true, true) => "full",
            (false, true) => "video",
            _ => "audio",
        }
        .to_string();

        let shared = video_local_path
            .as_ref()
            .map(|vp| vp == &audio_local_path)
            .unwrap_or(false);
        let combined_size = if shared {
            video_size_bytes
        } else {
            audio_size_bytes + video_size_bytes
        };

        let duration_ms = if analysis.inspection.duration_ms > 1000 {
            analysis.inspection.duration_ms
        } else if request.duration_hint_ms > 0 {
            request.duration_hint_ms
        } else {
            existing.as_ref().map(|t| t.duration_ms).unwrap_or(180_000)
        };

        let stored = StoredTrack {
            video_id: video_id.clone(),
            title: if request.title.trim().is_empty() {
                existing.as_ref().map(|t| t.title.clone()).unwrap_or_else(|| "Track".to_string())
            } else {
                request.title
            },
            artist: if request.artist.trim().is_empty() {
                existing.as_ref().map(|t| t.artist.clone()).unwrap_or_else(|| "Artist".to_string())
            } else {
                request.artist
            },
            album: request.album.or_else(|| existing.and_then(|t| t.album)),
            thumbnail_url: request.thumbnail_url,
            artwork_local_path: resolved_art_path,
            audio_local_path,
            video_local_path,
            media_type: resolved_mode,
            duration_ms,
            quality: request.quality,
            bitrate_label,
            video_quality_label,
            audio_size_bytes: if shared { 0 } else { audio_size_bytes },
            video_size_bytes,
            file_size_bytes: combined_size,
            downloaded_at_ms: now_ms(),
            codec: analysis.inspection.codec,
            sample_rate: analysis.inspection.sample_rate,
            waveform_peaks: analysis.waveform_peaks,
            integrated_lufs: analysis.integrated_lufs,
            replay_gain_db: analysis.replay_gain_db,
            peak_linear: analysis.peak_linear,
        };

        self.storage.upsert_track(&stored)?;
        let _ = self.storage.remove_job(&video_id);
        reporter.emit("completed", 1.0, combined_size, combined_size, None, true);
        Ok(stored)
    }

    #[allow(clippy::too_many_arguments)]
    async fn download_candidates<F>(
        &self,
        video_id: &str,
        request_json: &str,
        candidates: &[StreamCandidate],
        temp_part: &Path,
        media_kind: &str,
        token: &CancellationToken,
        reason: &Arc<Mutex<InterruptReason>>,
        mut on_progress: F,
    ) -> Result<CandidateResult, A7MediaError>
    where
        F: FnMut(f64, u64, u64),
    {
        let mut last_err: Option<A7MediaError> = None;

        for candidate in candidates {
            check_cancelled(token, reason)?;
            let resolved_ext = if !candidate.ext.is_empty() {
                candidate.ext.clone()
            } else if candidate.url.to_ascii_lowercase().contains(".mp3") {
                "mp3".to_string()
            } else {
                "m4a".to_string()
            };

            let res = if candidate.kind == "hls_m4a" || candidate.kind == "hls_mp3" {
                let _ = tokio::fs::remove_file(temp_part).await;
                self.download_hls_streaming(
                    &candidate.url,
                    &candidate.headers,
                    temp_part,
                    token,
                    reason,
                    &mut on_progress,
                )
                .await
            } else {
                self.download_direct_resumable(
                    video_id,
                    request_json,
                    &candidate.url,
                    &candidate.headers,
                    temp_part,
                    media_kind,
                    token,
                    reason,
                    &mut on_progress,
                )
                .await
            };

            match res {
                Ok(()) => {
                    return Ok(CandidateResult {
                        resolved_ext,
                        quality_label: candidate.quality_label.clone(),
                    });
                }
                Err(A7MediaError::Paused) => {
                    return Err(A7MediaError::Paused);
                }
                Err(A7MediaError::Cancelled) => {
                    let _ = tokio::fs::remove_file(temp_part).await;
                    return Err(A7MediaError::Cancelled);
                }
                Err(err) => {
                    last_err = Some(err);
                    let _ = tokio::fs::remove_file(temp_part).await;
                }
            }
        }

        Err(last_err.unwrap_or_else(|| A7MediaError::Network {
            message: format!("All {media_kind} download candidates failed"),
        }))
    }

    #[allow(clippy::too_many_arguments)]
    async fn download_direct_resumable<F>(
        &self,
        video_id: &str,
        request_json: &str,
        url: &str,
        headers_map: &HashMap<String, String>,
        temp_part: &Path,
        media_kind: &str,
        token: &CancellationToken,
        reason: &Arc<Mutex<InterruptReason>>,
        on_progress: &mut F,
    ) -> Result<(), A7MediaError>
    where
        F: FnMut(f64, u64, u64),
    {
        if url.starts_with("file://") {
            let src = strip_file_scheme(url);
            tokio::fs::copy(src, temp_part).await?;
            let size = tokio::fs::metadata(temp_part).await?.len();
            on_progress(1.0, size, size);
            return Ok(());
        }

        let existing_len = tokio::fs::metadata(temp_part)
            .await
            .map(|m| m.len())
            .unwrap_or(0);

        let mut req_headers = build_header_map(headers_map);
        let mut resume_offset = existing_len;
        if resume_offset > 0 {
            if let Ok(val) = HeaderValue::from_str(&format!("bytes={resume_offset}-")) {
                req_headers.insert(RANGE, val);
            }
        }

        let resp = self.client.get(url).headers(req_headers).send().await?;
        let status = resp.status();
        if status.as_u16() == 416 {
            // Range unsatisfied -> restart cleanly from byte 0
            let _ = tokio::fs::remove_file(temp_part).await;
            let fresh_resp = self
                .client
                .get(url)
                .headers(build_header_map(headers_map))
                .send()
                .await?;
            if !fresh_resp.status().is_success() {
                return Err(A7MediaError::Network {
                    message: format!("HTTP {} from upstream", fresh_resp.status()),
                });
            }
            return self
                .stream_response_to_file(
                    video_id,
                    request_json,
                    url,
                    media_kind,
                    fresh_resp,
                    temp_part,
                    0,
                    token,
                    reason,
                    on_progress,
                )
                .await;
        }

        if !status.is_success() && status.as_u16() != 206 {
            return Err(A7MediaError::Network {
                message: format!("HTTP {status} from upstream"),
            });
        }

        if status.as_u16() == 200 {
            resume_offset = 0;
        }

        self.stream_response_to_file(
            video_id,
            request_json,
            url,
            media_kind,
            resp,
            temp_part,
            resume_offset,
            token,
            reason,
            on_progress,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn stream_response_to_file<F>(
        &self,
        video_id: &str,
        request_json: &str,
        url: &str,
        media_kind: &str,
        resp: reqwest::Response,
        temp_part: &Path,
        resume_offset: u64,
        token: &CancellationToken,
        reason: &Arc<Mutex<InterruptReason>>,
        on_progress: &mut F,
    ) -> Result<(), A7MediaError>
    where
        F: FnMut(f64, u64, u64),
    {
        let content_len = resp.content_length().unwrap_or(0);
        let total_expected = if resume_offset > 0 && content_len > 0 {
            resume_offset + content_len
        } else {
            content_len
        };

        let mut file = if resume_offset > 0 {
            let mut f = tokio::fs::OpenOptions::new()
                .create(true)
                .write(true)
                .open(temp_part)
                .await?;
            f.seek(std::io::SeekFrom::Start(resume_offset)).await?;
            f.set_len(resume_offset).await?;
            f
        } else {
            tokio::fs::File::create(temp_part).await?
        };

        let mut writer = BufWriter::with_capacity(WRITE_BUFFER_BYTES, &mut file);
        let mut written = resume_offset;
        let mut stream = resp.bytes_stream();

        loop {
            tokio::select! {
                _ = token.cancelled() => {
                    let _ = writer.flush().await;
                    let why = reason.lock().map(|r| *r).unwrap_or(InterruptReason::Cancel);
                    if why == InterruptReason::Pause {
                        let _ = self.storage.save_paused_job(
                            video_id,
                            request_json,
                            &temp_part.to_string_lossy(),
                            url,
                            media_kind,
                            written,
                            total_expected,
                            "paused",
                            now_ms(),
                        );
                        return Err(A7MediaError::Paused);
                    }
                    return Err(A7MediaError::Cancelled);
                }
                maybe_chunk = stream.next() => {
                    match maybe_chunk {
                        Some(Ok(chunk)) => {
                            writer.write_all(&chunk).await?;
                            written += chunk.len() as u64;
                            let ratio = if total_expected > 0 {
                                (written as f64 / total_expected as f64).clamp(0.0, 1.0)
                            } else {
                                0.45
                            };
                            on_progress(ratio, written, total_expected);
                        }
                        Some(Err(err)) => {
                            let _ = writer.flush().await;
                            return Err(A7MediaError::Network { message: err.to_string() });
                        }
                        None => break,
                    }
                }
            }
        }

        writer.flush().await?;
        drop(writer);
        file.sync_data().await?;
        Ok(())
    }

    async fn download_hls_streaming<F>(
        &self,
        m3u8_url: &str,
        headers_map: &HashMap<String, String>,
        temp_part: &Path,
        token: &CancellationToken,
        reason: &Arc<Mutex<InterruptReason>>,
        on_progress: &mut F,
    ) -> Result<(), A7MediaError>
    where
        F: FnMut(f64, u64, u64),
    {
        check_cancelled(token, reason)?;
        let base_url = Url::parse(m3u8_url).map_err(|e| A7MediaError::InvalidInput {
            message: format!("Invalid HLS playlist URL: {e}"),
        })?;
        let req_headers = build_header_map(headers_map);

        let playlist_text = self
            .client
            .get(m3u8_url)
            .headers(req_headers.clone())
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;

        let seg_urls = parse_hls_segment_urls(&base_url, &playlist_text);
        if seg_urls.is_empty() {
            return Err(A7MediaError::InvalidMedia {
                message: "No playable segments found in HLS playlist".to_string(),
            });
        }

        // Write segments sequentially into disk file via fixed buffer using small prefetch window
        // so memory usage stays tiny (max ~3 segments in flight instead of the whole song!).
        let file = tokio::fs::File::create(temp_part).await?;
        let mut writer = BufWriter::with_capacity(WRITE_BUFFER_BYTES, file);
        let total_segs = seg_urls.len();
        let mut written_bytes = 0u64;

        let window_size = if self.current_resource_state().low_power_mode { 2 } else { 3 };
        let mut idx = 0usize;

        while idx < total_segs {
            check_cancelled(token, reason)?;
            let end = (idx + window_size).min(total_segs);
            let mut handles = Vec::with_capacity(end - idx);

            for seg_url in &seg_urls[idx..end] {
                let cli = self.client.clone();
                let u = seg_url.clone();
                let hdrs = req_headers.clone();
                let tok = token.clone();
                handles.push(tokio::spawn(async move {
                    tokio::select! {
                        _ = tok.cancelled() => Err(A7MediaError::Cancelled),
                        res = async {
                            let r = cli.get(&u).headers(hdrs).send().await?.error_for_status()?;
                            let bytes = r.bytes().await?;
                            Ok::<_, A7MediaError>(bytes)
                        } => res
                    }
                }));
            }

            for h in handles {
                let bytes = h.await.map_err(|e| A7MediaError::Io {
                    message: format!("HLS worker join error: {e}"),
                })??;
                check_cancelled(token, reason)?;
                writer.write_all(&bytes).await?;
                written_bytes += bytes.len() as u64;
                idx += 1;
                let avg = written_bytes as f64 / (idx as f64);
                let est_total = (avg * total_segs as f64).round() as u64;
                let ratio = (idx as f64 / total_segs as f64).clamp(0.0, 1.0);
                on_progress(ratio, written_bytes, est_total);
            }
        }

        writer.flush().await?;
        let mut inner = writer.into_inner();
        inner.sync_data().await?;
        Ok(())
    }
}

struct CandidateResult {
    resolved_ext: String,
    quality_label: Option<String>,
}

struct ThrottledReporter {
    video_id: String,
    mode: String,
    sink: Option<Arc<dyn ProgressSink>>,
    resource_state: Arc<RwLock<EngineResourceState>>,
    last_progress: f64,
    last_emit: Instant,
}

impl ThrottledReporter {
    fn new(
        video_id: String,
        mode: String,
        sink: Option<Arc<dyn ProgressSink>>,
        resource_state: Arc<RwLock<EngineResourceState>>,
    ) -> Self {
        Self {
            video_id,
            mode,
            sink,
            resource_state,
            last_progress: -1.0,
            last_emit: Instant::now() - PROGRESS_MIN_INTERVAL,
        }
    }

    fn emit(
        &mut self,
        status: &str,
        progress: f64,
        written_bytes: u64,
        total_bytes: u64,
        error_message: Option<String>,
        force: bool,
    ) {
        let Some(ref sink) = self.sink else { return };
        let in_bg = self
            .resource_state
            .read()
            .map(|s| s.in_background)
            .unwrap_or(false);
        if in_bg && !force {
            return;
        }
        let now = Instant::now();
        if !force
            && (progress - self.last_progress).abs() < PROGRESS_MIN_DELTA
            && now.duration_since(self.last_emit) < PROGRESS_MIN_INTERVAL
        {
            return;
        }
        self.last_progress = progress;
        self.last_emit = now;
        sink.on_progress(DownloadProgressEvent {
            video_id: self.video_id.clone(),
            status: status.to_string(),
            progress: progress.clamp(0.0, 1.0),
            written_bytes,
            total_bytes,
            mode: self.mode.clone(),
            error_message,
        });
    }
}

fn check_cancelled(
    token: &CancellationToken,
    reason: &Arc<Mutex<InterruptReason>>,
) -> Result<(), A7MediaError> {
    if token.is_cancelled() {
        let why = reason.lock().map(|r| *r).unwrap_or(InterruptReason::Cancel);
        if why == InterruptReason::Pause {
            return Err(A7MediaError::Paused);
        }
        return Err(A7MediaError::Cancelled);
    }
    Ok(())
}

fn build_header_map(headers_map: &HashMap<String, String>) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (k, v) in headers_map {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            map.insert(name, val);
        }
    }
    if !map.contains_key(USER_AGENT) {
        map.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_USER_AGENT));
    }
    map
}

pub fn parse_hls_segment_urls(base_url: &Url, playlist_text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for raw_line in playlist_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXT-X-MAP:") {
            if let Some(uri_idx) = rest.find("URI=\"") {
                let after = &rest[uri_idx + 5..];
                if let Some(end_q) = after.find('"') {
                    let raw_uri = &after[..end_q];
                    if let Ok(resolved) = base_url.join(raw_uri) {
                        out.push(resolved.to_string());
                    }
                }
            }
            continue;
        }
        if line.starts_with('#') {
            continue;
        }
        if let Ok(resolved) = base_url.join(line) {
            out.push(resolved.to_string());
        }
    }
    out
}

async fn fetch_or_load_artwork(
    client: Client,
    existing_path: Option<String>,
    remote_url: Option<String>,
    target_path: PathBuf,
) -> (String, Option<Vec<u8>>) {
    if let Some(existing) = existing_path {
        if let Ok(bytes) = tokio::fs::read(&existing).await {
            if bytes.len() >= 512 {
                return (existing, Some(bytes));
            }
        }
    }
    if let Some(url) = remote_url {
        if let Ok(resp) = client.get(&url).send().await {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if bytes.len() >= 512 {
                        let vec = bytes.to_vec();
                        if tokio::fs::write(&target_path, &vec).await.is_ok() {
                            return (target_path.to_string_lossy().to_string(), Some(vec));
                        }
                    }
                }
            }
        }
    }
    (String::new(), None)
}

fn fallback_analysis(duration_hint_ms: u64) -> AudioAnalysis {
    AudioAnalysis {
        inspection: crate::models::AudioInspection {
            is_valid: true,
            format: "m4a".to_string(),
            codec: "aac".to_string(),
            duration_ms: duration_hint_ms,
            sample_rate: 44100,
            channels: 2,
            bitrate_kbps: 0,
            file_size_bytes: 0,
        },
        waveform_peaks: Vec::new(),
        integrated_lufs: -14.0,
        replay_gain_db: 0.0,
        peak_linear: 1.0,
    }
}

pub fn sanitize_id(raw: &str) -> String {
    raw.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' })
        .collect()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
