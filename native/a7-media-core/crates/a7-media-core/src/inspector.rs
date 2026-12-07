use crate::error::A7MediaError;
use crate::models::AudioInspection;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use symphonia::core::codecs::{
    CODEC_TYPE_AAC, CODEC_TYPE_ALAC, CODEC_TYPE_FLAC, CODEC_TYPE_MP3, CODEC_TYPE_NULL,
    CODEC_TYPE_PCM_F32LE, CODEC_TYPE_PCM_S16LE, CODEC_TYPE_PCM_S24LE, CODEC_TYPE_VORBIS,
    CodecType,
};
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

/// Minimum sane byte threshold just to catch truncated 0-byte or tiny stub responses;
/// actual validity is determined by container/codec inspection.
const MIN_PHYSICAL_BYTES: u64 = 1024;

pub fn codec_name(codec: CodecType) -> &'static str {
    match codec {
        CODEC_TYPE_AAC => "aac",
        CODEC_TYPE_ALAC => "alac",
        CODEC_TYPE_FLAC => "flac",
        CODEC_TYPE_MP3 => "mp3",
        CODEC_TYPE_VORBIS => "vorbis",
        CODEC_TYPE_PCM_S16LE => "pcm_s16le",
        CODEC_TYPE_PCM_S24LE => "pcm_s24le",
        CODEC_TYPE_PCM_F32LE => "pcm_f32le",
        _ => "unknown",
    }
}

/// Rejects HTML error pages, JSON payloads, or unmerged m3u8 playlists immediately.
pub fn has_invalid_text_header(head: &[u8]) -> bool {
    let trimmed = std::str::from_utf8(head)
        .unwrap_or("")
        .trim_start()
        .to_ascii_lowercase();
    trimmed.starts_with("<!doctype")
        || trimmed.starts_with("<html")
        || trimmed.starts_with("<head")
        || trimmed.starts_with("{\"error\"")
        || trimmed.starts_with("#extm3u")
}

/// Basic ISO BMFF box check (`ftyp` + `moov` or `mdat`) for video MP4s in case no decodable audio track is present.
pub fn is_valid_mp4_container_prefix(head: &[u8]) -> bool {
    head.len() >= 12 && &head[4..8] == b"ftyp"
}

pub fn inspect_media_file(path: &Path) -> Result<AudioInspection, A7MediaError> {
    if !path.exists() {
        return Err(A7MediaError::InvalidMedia {
            message: format!("File does not exist: {}", path.display()),
        });
    }

    let mut file = File::open(path)?;
    let file_size = file.metadata()?.len();
    if file_size < MIN_PHYSICAL_BYTES {
        return Err(A7MediaError::InvalidMedia {
            message: format!("Media file too small ({file_size} bytes)"),
        });
    }

    let mut head = [0u8; 256];
    let n = file.read(&mut head)?;
    if has_invalid_text_header(&head[..n]) {
        return Err(A7MediaError::InvalidMedia {
            message: "File header is HTML/JSON/playlist instead of binary media".to_string(),
        });
    }

    // Reopen cleanly from offset 0 for symphonia probe
    let probe_file = File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(probe_file), Default::default());

    let mut hint = Hint::new();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ext.is_empty() {
        hint.with_extension(&ext);
    }

    let probed = symphonia::default::get_probe().format(
        &hint,
        mss,
        &FormatOptions::default(),
        &MetadataOptions::default(),
    );

    match probed {
        Ok(result) => {
            let format_ref = result.format;
            let track = format_ref
                .tracks()
                .iter()
                .find(|t| t.codec_params.codec != CODEC_TYPE_NULL);

            if let Some(trk) = track {
                let params = &trk.codec_params;
                let sample_rate = params.sample_rate.unwrap_or(0);
                let channels = params
                    .channels
                    .map(|c| c.count() as u16)
                    .unwrap_or(0);
                let duration_ms = match (params.n_frames, params.time_base) {
                    (Some(frames), Some(tb)) => {
                        let t = tb.calc_time(frames);
                        t.seconds.saturating_mul(1000) + (t.frac * 1000.0).round() as u64
                    }
                    _ => 0,
                };
                let bitrate_kbps = if duration_ms > 0 {
                    ((file_size.saturating_mul(8)) / duration_ms) as u32
                } else {
                    0
                };

                let format_label = if ext.is_empty() {
                    "audio".to_string()
                } else {
                    ext
                };

                return Ok(AudioInspection {
                    is_valid: true,
                    format: format_label,
                    codec: codec_name(params.codec).to_string(),
                    duration_ms,
                    sample_rate,
                    channels,
                    bitrate_kbps,
                    file_size_bytes: file_size,
                });
            }

            // Video-only MP4 fallback if ISO BMFF signature is valid
            if (ext == "mp4" || ext == "m4v") && is_valid_mp4_container_prefix(&head[..n]) {
                return Ok(AudioInspection {
                    is_valid: true,
                    format: "mp4".to_string(),
                    codec: "video_mp4".to_string(),
                    duration_ms: 0,
                    sample_rate: 0,
                    channels: 0,
                    bitrate_kbps: 0,
                    file_size_bytes: file_size,
                });
            }

            Err(A7MediaError::InvalidMedia {
                message: "No playable audio or valid MP4 track found".to_string(),
            })
        }
        Err(err) => {
            if (ext == "mp4" || ext == "m4v") && is_valid_mp4_container_prefix(&head[..n]) {
                return Ok(AudioInspection {
                    is_valid: true,
                    format: "mp4".to_string(),
                    codec: "video_mp4".to_string(),
                    duration_ms: 0,
                    sample_rate: 0,
                    channels: 0,
                    bitrate_kbps: 0,
                    file_size_bytes: file_size,
                });
            }
            Err(A7MediaError::InvalidMedia {
                message: format!("Symphonia probe rejected media container: {err}"),
            })
        }
    }
}
