use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct AudioInspection {
    pub is_valid: bool,
    pub format: String,
    pub codec: String,
    pub duration_ms: u64,
    pub sample_rate: u32,
    pub channels: u16,
    pub bitrate_kbps: u32,
    pub file_size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct TrackTags {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub has_cover_art: bool,
    pub cover_mime: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct AudioAnalysis {
    pub inspection: AudioInspection,
    pub waveform_peaks: Vec<u8>,
    pub integrated_lufs: f64,
    pub replay_gain_db: f64,
    pub peak_linear: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct StoredTrack {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub thumbnail_url: String,
    pub artwork_local_path: String,
    pub audio_local_path: String,
    pub video_local_path: Option<String>,
    pub media_type: String,
    pub duration_ms: u64,
    pub quality: String,
    pub bitrate_label: String,
    pub video_quality_label: Option<String>,
    pub audio_size_bytes: u64,
    pub video_size_bytes: u64,
    pub file_size_bytes: u64,
    pub downloaded_at_ms: i64,
    pub codec: String,
    pub sample_rate: u32,
    pub waveform_peaks: Vec<u8>,
    pub integrated_lufs: f64,
    pub replay_gain_db: f64,
    pub peak_linear: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct StreamCandidate {
    pub url: String,
    pub kind: String, // "direct" | "hls_m4a" | "hls_mp3"
    pub ext: String,  // "m4a" | "mp3" | "mp4"
    pub quality_label: Option<String>,
    pub headers: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct DownloadRequest {
    pub video_id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub thumbnail_url: String,
    pub artwork_url: Option<String>,
    pub existing_artwork_path: Option<String>,
    pub mode: String,    // "audio" | "video" | "full"
    pub quality: String, // "auto" | "high" | "medium"
    pub duration_hint_ms: u64,
    pub bitrate_label_hint: Option<String>,
    pub video_quality_label_hint: Option<String>,
    pub audio_candidates: Vec<StreamCandidate>,
    pub video_candidates: Vec<StreamCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct DownloadProgressEvent {
    pub video_id: String,
    pub status: String, // "probing" | "downloading" | "analyzing" | "paused" | "completed" | "error" | "cancelled"
    pub progress: f64,
    pub written_bytes: u64,
    pub total_bytes: u64,
    pub mode: String,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct EngineResourceState {
    pub low_power_mode: bool,
    pub thermal_level: u8, // 0=nominal, 1=fair, 2=serious, 3=critical
    pub in_background: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct StorageUsage {
    pub total_bytes: u64,
    pub track_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct ProxyStreamRegistration {
    pub stream_id: String,
    pub upstream_url: String,
    pub headers: HashMap<String, String>,
    pub mime_type: String,
    pub content_length_hint: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct CoverPalette {
    pub primary_hex: String,
    pub secondary_hex: String,
    pub accent_hex: String,
    pub top_left_hex: String,
    pub top_right_hex: String,
    pub bottom_left_hex: String,
    pub bottom_right_hex: String,
    pub is_dark: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct ResolvedCover {
    pub cache_key: String,
    pub resolved_url: String,
    pub source_kind: String,
    pub width: u32,
    pub height: u32,
    pub palette: Option<CoverPalette>,
}

#[derive(Debug, Clone, Serialize, Deserialize, uniffi::Record)]
pub struct HomeCacheEntry {
    pub composite_key: String,
    pub scope_key: String,
    pub kind: String,
    pub payload_json: String,
    pub generated_at_ms: i64,
}
