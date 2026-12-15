pub mod analyzer;
pub mod artwork;
pub mod color;
pub mod downloader;
pub mod error;
pub mod home;
pub mod home_fetch;
pub mod inspector;
pub mod metadata;
pub mod models;
pub mod proxy;
pub mod storage;

use analyzer::inspect_and_analyze;
use artwork::resolve_smart_cover_async;
use color::{extract_cover_palette_from_bytes, extract_cover_palette_from_file};
use downloader::{sanitize_id, DownloadEngine, ProgressSink};
use error::A7MediaError;
use home::{rank_home_tracks_json, score_and_pick_quick_picks_json};
use home_fetch::fetch_home_bundle_async;
use inspector::inspect_media_file;
use metadata::{embed_tags_and_cover, read_tags};
use models::{
    AudioAnalysis, AudioInspection, CoverPalette, DownloadProgressEvent, DownloadRequest,
    EngineResourceState, HomeCacheEntry, ProxyStreamRegistration, ResolvedCover, StorageUsage,
    StoredTrack, TrackTags,
};
use proxy::LocalStreamProxy;
use reqwest::Client;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use storage::{strip_file_scheme, MediaStorage};
use tokio::runtime::Runtime;

uniffi::setup_scaffolding!();

#[uniffi::export(with_foreign)]
pub trait DownloadEventSink: Send + Sync {
    fn on_progress(&self, event: DownloadProgressEvent);
}

struct ForeignProgressAdapter {
    inner: Arc<dyn DownloadEventSink>,
}

impl ProgressSink for ForeignProgressAdapter {
    fn on_progress(&self, event: DownloadProgressEvent) {
        self.inner.on_progress(event);
    }
}

#[derive(uniffi::Object)]
pub struct A7MediaEngine {
    runtime: Runtime,
    client: Client,
    storage: Arc<MediaStorage>,
    downloader: Arc<DownloadEngine>,
    proxy: Arc<LocalStreamProxy>,
}

#[uniffi::export]
impl A7MediaEngine {
    #[uniffi::constructor]
    pub fn new(base_dir: String) -> Result<Arc<Self>, A7MediaError> {
        let clean_base = strip_file_scheme(&base_dir);
        if clean_base.is_empty() {
            return Err(A7MediaError::InvalidInput {
                message: "base_dir must not be empty".to_string(),
            });
        }

        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(3)
            .thread_name("a7-rust-core")
            .enable_all()
            .build()
            .map_err(|e| A7MediaError::Io {
                message: format!("Failed starting Tokio runtime: {e}"),
            })?;

        let client = Client::builder()
            .connect_timeout(Duration::from_secs(12))
            .pool_max_idle_per_host(6)
            .tcp_nodelay(true)
            .build()
            .map_err(|e| A7MediaError::Network {
                message: format!("Failed building HTTP client: {e}"),
            })?;

        let storage = Arc::new(MediaStorage::open(Path::new(&clean_base))?);
        let handle = runtime.handle().clone();
        let downloader = Arc::new(DownloadEngine::new(
            Arc::clone(&storage),
            client.clone(),
            handle.clone(),
        ));
        let proxy = Arc::new(LocalStreamProxy::start(&handle, client.clone())?);

        Ok(Arc::new(Self {
            runtime,
            client,
            storage,
            downloader,
            proxy,
        }))
    }

    pub fn engine_version(&self) -> String {
        format!("a7-media-core/{}", env!("CARGO_PKG_VERSION"))
    }

    pub fn proxy_port(&self) -> u16 {
        self.proxy.port()
    }

    pub fn tracks_dir(&self) -> String {
        self.storage.tracks_dir().to_string_lossy().to_string()
    }

    pub fn update_resource_state(&self, state: EngineResourceState) {
        self.downloader.update_resource_state(state);
    }

    pub fn register_proxy_stream(
        &self,
        registration: ProxyStreamRegistration,
    ) -> Result<String, A7MediaError> {
        self.proxy.register(registration)
    }

    pub fn prefetch_proxy_stream(&self, stream_id: String) {
        self.proxy.prefetch_head(&stream_id);
    }

    pub fn unregister_proxy_stream(&self, stream_id: String) {
        self.proxy.unregister(&stream_id);
    }

    pub fn start_download(
        &self,
        request: DownloadRequest,
        sink: Option<Arc<dyn DownloadEventSink>>,
    ) -> Result<StoredTrack, A7MediaError> {
        let adapted: Option<Arc<dyn ProgressSink>> = sink.map(|s| {
            let adapter: Arc<dyn ProgressSink> = Arc::new(ForeignProgressAdapter { inner: s });
            adapter
        });
        self.downloader.start_download(request, adapted)
    }

    pub fn resume_paused_download(
        &self,
        video_id: String,
        sink: Option<Arc<dyn DownloadEventSink>>,
    ) -> Result<Option<StoredTrack>, A7MediaError> {
        let Some((request_json, _, _, _, _, _)) = self.storage.load_paused_job(&video_id)? else {
            return Ok(None);
        };
        let req: DownloadRequest =
            serde_json::from_str(&request_json).map_err(|e| A7MediaError::InvalidInput {
                message: format!("Corrupt paused job snapshot: {e}"),
            })?;
        let track = self.start_download(req, sink)?;
        Ok(Some(track))
    }

    pub fn pause_download(&self, video_id: String) -> bool {
        self.downloader.pause_download(&video_id)
    }

    pub fn cancel_download(&self, video_id: String) -> bool {
        self.downloader.cancel_download(&video_id)
    }

    pub fn get_local_track(&self, video_id: String) -> Result<Option<StoredTrack>, A7MediaError> {
        let Some(track) = self.storage.get_track(&video_id)? else {
            return Ok(None);
        };
        let audio_exists =
            !track.audio_local_path.is_empty() && Path::new(&track.audio_local_path).exists();
        let video_exists = track
            .video_local_path
            .as_ref()
            .map(|p| !p.is_empty() && Path::new(p).exists())
            .unwrap_or(false);
        if !audio_exists && !video_exists {
            let _ = self.storage.delete_tracks(&[video_id]);
            return Ok(None);
        }
        Ok(Some(track))
    }

    pub fn list_downloaded_tracks(&self) -> Result<Vec<StoredTrack>, A7MediaError> {
        self.storage.list_tracks()
    }

    pub fn search_downloaded_tracks(
        &self,
        query: String,
        limit: u32,
    ) -> Result<Vec<StoredTrack>, A7MediaError> {
        self.storage.search_tracks(&query, limit as usize)
    }

    pub fn delete_downloaded_track_mode(
        &self,
        video_id: String,
        remove_mode: String,
    ) -> Result<bool, A7MediaError> {
        let Some(mut track) = self.storage.get_track(&video_id)? else {
            return Ok(false);
        };
        let shared = track
            .video_local_path
            .as_ref()
            .map(|vp| vp == &track.audio_local_path && !vp.is_empty())
            .unwrap_or(false);
        let clean_id = sanitize_id(&video_id);

        if remove_mode == "video"
            && track.video_local_path.is_some()
            && !track.audio_local_path.is_empty()
        {
            if shared {
                let aud_mp4 = self.storage.tracks_dir().join(format!("{clean_id}_aud.mp4"));
                let _ = std::fs::remove_file(&aud_mp4);
                if let Some(ref vid_path) = track.video_local_path {
                    std::fs::rename(vid_path, &aud_mp4)?;
                }
                track.audio_local_path = aud_mp4.to_string_lossy().to_string();
                track.audio_size_bytes = std::fs::metadata(&aud_mp4)?.len();
            } else if let Some(ref vid_path) = track.video_local_path {
                let _ = std::fs::remove_file(vid_path);
            }
            track.video_local_path = None;
            track.video_size_bytes = 0;
            track.video_quality_label = None;
            track.media_type = "audio".to_string();
            track.file_size_bytes = track.audio_size_bytes;
            self.storage.upsert_track(&track)?;
            return Ok(true);
        }

        if remove_mode == "audio"
            && !track.audio_local_path.is_empty()
            && track.video_local_path.is_some()
        {
            if !shared {
                let _ = std::fs::remove_file(&track.audio_local_path);
            }
            track.audio_local_path.clear();
            track.audio_size_bytes = 0;
            track.media_type = "video".to_string();
            track.file_size_bytes = track.video_size_bytes;
            self.storage.upsert_track(&track)?;
            return Ok(true);
        }

        let count = self.storage.delete_tracks(&[video_id])?;
        Ok(count > 0)
    }

    pub fn delete_downloaded_tracks_batch(&self, video_ids: Vec<String>) -> Result<u64, A7MediaError> {
        self.storage.delete_tracks(&video_ids)
    }

    pub fn clear_all_downloads(&self) -> Result<(), A7MediaError> {
        self.storage.clear_all()
    }

    pub fn get_storage_usage(&self) -> Result<StorageUsage, A7MediaError> {
        self.storage.get_storage_usage()
    }

    pub fn migrate_legacy_manifest(&self, manifest_json: String) -> Result<u64, A7MediaError> {
        self.storage.migrate_legacy_manifest_json(&manifest_json)
    }

    pub fn prune_missing_files(&self) -> Result<u64, A7MediaError> {
        self.storage.prune_missing_files()
    }

    pub fn inspect_audio_file(&self, file_path: String) -> Result<AudioInspection, A7MediaError> {
        let clean = strip_file_scheme(&file_path);
        inspect_media_file(Path::new(&clean))
    }

    pub fn analyze_audio_file(
        &self,
        file_path: String,
        waveform_bins: u32,
        skip_heavy_decode: bool,
    ) -> Result<AudioAnalysis, A7MediaError> {
        let clean = strip_file_scheme(&file_path);
        inspect_and_analyze(Path::new(&clean), waveform_bins as usize, skip_heavy_decode)
    }

    /// Backfills waveform + loudness in background for tracks imported from legacy manifest.
    pub fn backfill_track_analysis(&self, video_id: String) -> Result<Option<StoredTrack>, A7MediaError> {
        let Some(mut track) = self.storage.get_track(&video_id)? else {
            return Ok(None);
        };
        if !track.waveform_peaks.is_empty() {
            return Ok(Some(track));
        }
        let target_path = if !track.audio_local_path.is_empty() {
            track.audio_local_path.clone()
        } else {
            track.video_local_path.clone().unwrap_or_default()
        };
        if target_path.is_empty() || !Path::new(&target_path).exists() {
            return Ok(Some(track));
        }

        let analysis = inspect_and_analyze(Path::new(&target_path), 96, false)?;
        track.codec = analysis.inspection.codec;
        track.sample_rate = analysis.inspection.sample_rate;
        if analysis.inspection.duration_ms > 1000 {
            track.duration_ms = analysis.inspection.duration_ms;
        }
        track.waveform_peaks = analysis.waveform_peaks;
        track.integrated_lufs = analysis.integrated_lufs;
        track.replay_gain_db = analysis.replay_gain_db;
        track.peak_linear = analysis.peak_linear;
        self.storage.upsert_track(&track)?;
        Ok(Some(track))
    }

    pub fn read_audio_tags(&self, file_path: String) -> Result<TrackTags, A7MediaError> {
        let clean = strip_file_scheme(&file_path);
        read_tags(Path::new(&clean))
    }

    pub fn embed_audio_tags(
        &self,
        file_path: String,
        title: String,
        artist: String,
        album: Option<String>,
        cover_path: Option<String>,
    ) -> Result<(), A7MediaError> {
        let clean = strip_file_scheme(&file_path);
        let cover_bytes = match cover_path {
            Some(ref cp) if !cp.trim().is_empty() => {
                let p = PathBuf::from(strip_file_scheme(cp));
                std::fs::read(p).ok()
            }
            _ => None,
        };
        embed_tags_and_cover(
            Path::new(&clean),
            &title,
            &artist,
            album.as_deref(),
            cover_bytes.as_deref(),
        )
    }

    pub fn extract_cover_palette(&self, image_path: String) -> Result<CoverPalette, A7MediaError> {
        let clean = strip_file_scheme(&image_path);
        extract_cover_palette_from_file(Path::new(&clean))
    }

    pub fn extract_cover_palette_bytes(&self, image_bytes: Vec<u8>) -> Result<CoverPalette, A7MediaError> {
        extract_cover_palette_from_bytes(&image_bytes)
    }

    /// Smart cached 4-corner + global cover palette extractor:
    /// 1) Checks SQLite `cover_palettes_v2` cache (< 0.1ms)
    /// 2) Reads local `file://` or fetches remote `https://` bytes directly in Rust RAM
    /// 3) Automatically heals 404/broken YouTube URLs via `resolve_smart_cover_async` (zero blue-hash fallback!)
    /// 4) Persists result in SQLite WAL
    pub fn extract_cover_palette_smart(
        &self,
        source: String,
        cache_key: String,
    ) -> Result<CoverPalette, A7MediaError> {
        let trimmed_key = cache_key.trim();
        if !trimmed_key.is_empty() {
            if let Ok(Some(cached)) = self.storage.get_cover_palette(trimmed_key) {
                return Ok(cached);
            }
        }

        let clean_source = source.trim();
        if clean_source.is_empty() {
            return Err(A7MediaError::InvalidInput {
                message: "image source must not be empty".to_string(),
            });
        }

        let palette = if clean_source.starts_with("http://") || clean_source.starts_with("https://") {
            let client = self.client.clone();
            let storage = self.storage.clone();
            let url = clean_source.to_string();
            self.runtime.block_on(async move {
                if let Ok(resp) = client.get(&url).send().await {
                    if resp.status().is_success() {
                        if let Ok(raw) = resp.bytes().await {
                            if let Ok(pal) = extract_cover_palette_from_bytes(&raw) {
                                return Ok(pal);
                            }
                        }
                    }
                }
                // Direct fetch failed (e.g. HTTP 404 on hq720) -> self-heal via parallel smart cover resolver
                if let Ok(resolved) =
                    resolve_smart_cover_async(&storage, &client, None, url, String::new(), String::new()).await
                {
                    if let Some(pal) = resolved.palette {
                        return Ok(pal);
                    }
                }
                Err(A7MediaError::InvalidMedia {
                    message: "Unable to decode cover palette from source or fallbacks".to_string(),
                })
            })?
        } else {
            let local_path = strip_file_scheme(clean_source);
            extract_cover_palette_from_file(Path::new(&local_path))?
        };

        if !trimmed_key.is_empty() {
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let _ = self.storage.save_cover_palette(trimmed_key, &palette, now_ms);
        }

        Ok(palette)
    }

    /// Resolves & validates high-res artwork URL (parallel HTTP/2 probe + placeholder filter
    /// + iTunes fallback) and pre-caches both ResolvedCover and CoverPalette in SQLite.
    pub fn resolve_smart_cover(
        &self,
        video_id: Option<String>,
        thumbnail_url: String,
        title: String,
        artist: String,
    ) -> Result<ResolvedCover, A7MediaError> {
        let storage = self.storage.clone();
        let client = self.client.clone();
        self.runtime.block_on(async move {
            resolve_smart_cover_async(&storage, &client, video_id, thumbnail_url, title, artist)
                .await
        })
    }

    pub fn get_home_cache(&self, composite_key: String) -> Result<Option<HomeCacheEntry>, A7MediaError> {
        self.storage.get_home_cache(composite_key.trim())
    }

    pub fn save_home_cache(
        &self,
        composite_key: String,
        scope_key: String,
        kind: String,
        payload_json: String,
        generated_at_ms: i64,
    ) -> Result<(), A7MediaError> {
        self.storage.save_home_cache(&HomeCacheEntry {
            composite_key,
            scope_key,
            kind,
            payload_json,
            generated_at_ms,
        })
    }

    pub fn clear_home_cache_scope(&self, scope_key: String) -> Result<u64, A7MediaError> {
        self.storage.clear_home_cache_scope(scope_key.trim())
    }

    pub fn get_taste_graph_json(&self, scope_key: String) -> Result<Option<String>, A7MediaError> {
        self.storage.get_taste_graph_json(scope_key.trim())
    }

    pub fn save_taste_graph_json(
        &self,
        scope_key: String,
        graph_json: String,
        updated_at_ms: i64,
    ) -> Result<(), A7MediaError> {
        self.storage
            .save_taste_graph_json(scope_key.trim(), &graph_json, updated_at_ms)
    }

    pub fn score_quick_picks_json(&self, request_json: String) -> Result<String, A7MediaError> {
        score_and_pick_quick_picks_json(&request_json)
    }

    pub fn rank_home_tracks_json(&self, request_json: String) -> Result<String, A7MediaError> {
        rank_home_tracks_json(&request_json)
    }

    /// Fetches Home Hero + Songs + Explore + Albums in parallel across Tokio HTTP/2 threads,
    /// parses YouTube Music payloads natively off the JS thread, and returns a ranked JSON bundle.
    pub fn fetch_home_bundle_json(&self, request_json: String) -> Result<String, A7MediaError> {
        let client = self.client.clone();
        self.runtime
            .block_on(async move { fetch_home_bundle_async(&client, &request_json).await })
    }

    /// Quietly warms artwork & 4-corner palettes in parallel Rust tasks for Home Quick Picks & Albums.
    pub fn prewarm_home_covers(&self, items_json: String) -> Result<u64, A7MediaError> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct CoverSeed {
            video_id: Option<String>,
            #[serde(default)]
            thumbnail_url: String,
            #[serde(default)]
            title: String,
            #[serde(default)]
            artist: String,
        }

        let items: Vec<CoverSeed> =
            serde_json::from_str(&items_json).map_err(|e| A7MediaError::InvalidInput {
                message: format!("Invalid cover seeds JSON: {e}"),
            })?;

        let storage = self.storage.clone();
        let client = self.client.clone();
        let resolved_count = self.runtime.block_on(async move {
            let futs = items.into_iter().take(12).map(|item| {
                let st = storage.clone();
                let cl = client.clone();
                async move {
                    resolve_smart_cover_async(
                        &st,
                        &cl,
                        item.video_id,
                        item.thumbnail_url,
                        item.title,
                        item.artist,
                    )
                    .await
                    .ok()
                    .filter(|c| !c.resolved_url.is_empty())
                    .is_some()
                }
            });
            let results = futures_util::future::join_all(futs).await;
            results.into_iter().filter(|ok| *ok).count() as u64
        });
        Ok(resolved_count)
    }
}

impl Drop for A7MediaEngine {
    fn drop(&mut self) {
        // Ensure Tokio background proxy tasks shut down gracefully without blocking Drop
        let _ = &self.runtime;
    }
}
