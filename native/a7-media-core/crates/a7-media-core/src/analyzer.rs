use crate::error::A7MediaError;
use crate::inspector::{codec_name, has_invalid_text_header};
use crate::models::{AudioAnalysis, AudioInspection};
use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::Path;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

const TARGET_STREAM_LUFS: f64 = -14.0;
const BLOCK_DURATION_SEC: f64 = 0.4;
const DEFAULT_WAVEFORM_BINS: usize = 96;

/// Single-pass streaming decoder:
/// 1. Validates container & extracts metadata (`AudioInspection`)
/// 2. Optionally decodes PCM chunk-by-chunk (constant low RAM!) to compute:
///    - Compact normalized waveform peaks (`0..=255`)
///    - Integrated perceptual loudness (LUFS) + ReplayGain dB + linear peak
pub fn inspect_and_analyze(
    path: &Path,
    waveform_bins: usize,
    skip_heavy_decode: bool,
) -> Result<AudioAnalysis, A7MediaError> {
    if !path.exists() {
        return Err(A7MediaError::InvalidMedia {
            message: format!("File not found: {}", path.display()),
        });
    }

    let mut head_file = File::open(path)?;
    let file_size = head_file.metadata()?.len();
    if file_size < 1024 {
        return Err(A7MediaError::InvalidMedia {
            message: format!("File too small ({file_size} bytes)"),
        });
    }
    let mut head = [0u8; 256];
    let n = head_file.read(&mut head)?;
    if has_invalid_text_header(&head[..n]) {
        return Err(A7MediaError::InvalidMedia {
            message: "Text/HTML/Playlist payload rejected".to_string(),
        });
    }

    let file = File::open(path)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ext.is_empty() {
        hint.with_extension(&ext);
    }

    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| A7MediaError::InvalidMedia {
            message: format!("Symphonia probe failed: {e}"),
        })?;

    let mut format = probed.format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| A7MediaError::InvalidMedia {
            message: "No audio stream present in container".to_string(),
        })?;

    let track_id = track.id;
    let params = track.codec_params.clone();
    let sample_rate = params.sample_rate.unwrap_or(44100);
    let channels = params.channels.map(|c| c.count() as u16).unwrap_or(2).max(1);
    let codec = codec_name(params.codec).to_string();

    let mut duration_ms = match (params.n_frames, params.time_base) {
        (Some(frames), Some(tb)) => {
            let t = tb.calc_time(frames);
            t.seconds.saturating_mul(1000) + (t.frac * 1000.0).round() as u64
        }
        _ => 0,
    };

    if skip_heavy_decode {
        let bitrate_kbps = if duration_ms > 0 {
            ((file_size.saturating_mul(8)) / duration_ms) as u32
        } else {
            0
        };
        return Ok(AudioAnalysis {
            inspection: AudioInspection {
                is_valid: true,
                format: if ext.is_empty() { "audio".to_string() } else { ext },
                codec,
                duration_ms,
                sample_rate,
                channels,
                bitrate_kbps,
                file_size_bytes: file_size,
            },
            waveform_peaks: Vec::new(),
            integrated_lufs: TARGET_STREAM_LUFS,
            replay_gain_db: 0.0,
            peak_linear: 0.0,
        });
    }

    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(|e| A7MediaError::InvalidMedia {
            message: format!("Audio decoder init failed: {e}"),
        })?;

    let target_bins = if waveform_bins == 0 {
        DEFAULT_WAVEFORM_BINS
    } else {
        waveform_bins.min(256)
    };

    // High-resolution intermediate buckets (8x target) resampled at end if exact frame count wasn't known upfront
    let fine_bucket_target = 1024usize;
    let total_expected_frames = params.n_frames.unwrap_or(0);
    let frames_per_fine_bucket = if total_expected_frames > 0 {
        ((total_expected_frames as usize) / fine_bucket_target).max(256)
    } else {
        (sample_rate as usize / 8).max(512)
    };

    let block_frames_target = ((sample_rate as f64) * BLOCK_DURATION_SEC).round() as usize;
    let mut block_energy_sum = 0.0_f64;
    let mut block_frame_count = 0usize;
    let mut block_lufs_values: Vec<f64> = Vec::with_capacity(1024);

    let mut fine_peaks: Vec<f32> = Vec::with_capacity(fine_bucket_target + 64);
    let mut cur_bucket_peak = 0.0_f32;
    let mut cur_bucket_frames = 0usize;

    let mut global_peak = 0.0_f64;
    let mut total_decoded_frames = 0u64;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(err)) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(_) => break,
        };

        if packet.track_id() != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        };

        let spec = *decoded.spec();
        let ch_count = spec.channels.count().max(1);
        let frames_in_pkt = decoded.frames();
        if frames_in_pkt == 0 {
            continue;
        }

        let buf = sample_buf.get_or_insert_with(|| {
            SampleBuffer::<f32>::new(decoded.capacity() as u64, spec)
        });
        if buf.capacity() < decoded.capacity() {
            *buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        }
        buf.copy_interleaved_ref(decoded);
        let samples = buf.samples();

        for frame_idx in 0..frames_in_pkt {
            let base = frame_idx * ch_count;
            let mut frame_max = 0.0_f32;
            let mut frame_sq_sum = 0.0_f64;

            for c in 0..ch_count {
                if let Some(&s) = samples.get(base + c) {
                    let abs_s = s.abs();
                    if abs_s > frame_max {
                        frame_max = abs_s;
                    }
                    let sf64 = s as f64;
                    frame_sq_sum += sf64 * sf64;
                }
            }

            if (frame_max as f64) > global_peak {
                global_peak = frame_max as f64;
            }

            if frame_max > cur_bucket_peak {
                cur_bucket_peak = frame_max;
            }
            cur_bucket_frames += 1;
            if cur_bucket_frames >= frames_per_fine_bucket {
                fine_peaks.push(cur_bucket_peak);
                cur_bucket_peak = 0.0;
                cur_bucket_frames = 0;
            }

            block_energy_sum += frame_sq_sum / (ch_count as f64);
            block_frame_count += 1;
            if block_frame_count >= block_frames_target {
                let mean_sq = (block_energy_sum / (block_frame_count as f64)).max(1e-12);
                let lufs = -0.691 + 10.0 * mean_sq.log10();
                if lufs > -70.0 {
                    block_lufs_values.push(lufs);
                }
                block_energy_sum = 0.0;
                block_frame_count = 0;
            }
        }

        total_decoded_frames += frames_in_pkt as u64;
    }

    if cur_bucket_frames > 0 {
        fine_peaks.push(cur_bucket_peak);
    }
    if block_frame_count > (block_frames_target / 4).max(1) {
        let mean_sq = (block_energy_sum / (block_frame_count as f64)).max(1e-12);
        let lufs = -0.691 + 10.0 * mean_sq.log10();
        if lufs > -70.0 {
            block_lufs_values.push(lufs);
        }
    }

    if duration_ms == 0 && sample_rate > 0 && total_decoded_frames > 0 {
        duration_ms = (total_decoded_frames.saturating_mul(1000)) / (sample_rate as u64);
    }
    let bitrate_kbps = if duration_ms > 0 {
        ((file_size.saturating_mul(8)) / duration_ms) as u32
    } else {
        0
    };

    let integrated_lufs = compute_gated_lufs(&block_lufs_values);
    let replay_gain_db = (TARGET_STREAM_LUFS - integrated_lufs).clamp(-18.0, 12.0);
    let waveform_peaks = resample_waveform(&fine_peaks, target_bins);

    Ok(AudioAnalysis {
        inspection: AudioInspection {
            is_valid: true,
            format: if ext.is_empty() { "audio".to_string() } else { ext },
            codec,
            duration_ms,
            sample_rate,
            channels,
            bitrate_kbps,
            file_size_bytes: file_size,
        },
        waveform_peaks,
        integrated_lufs,
        replay_gain_db,
        peak_linear: global_peak.min(1.0),
    })
}

fn compute_gated_lufs(blocks: &[f64]) -> f64 {
    if blocks.is_empty() {
        return TARGET_STREAM_LUFS;
    }
    let abs_powers: Vec<f64> = blocks
        .iter()
        .map(|&l| 10.0_f64.powf((l + 0.691) / 10.0))
        .collect();
    let abs_mean = abs_powers.iter().sum::<f64>() / (abs_powers.len() as f64);
    let rel_threshold = (-0.691 + 10.0 * abs_mean.max(1e-12).log10()) - 10.0;

    let mut gated_sum = 0.0_f64;
    let mut gated_count = 0usize;
    for (&lufs, &pow) in blocks.iter().zip(abs_powers.iter()) {
        if lufs >= rel_threshold {
            gated_sum += pow;
            gated_count += 1;
        }
    }
    if gated_count == 0 {
        return -0.691 + 10.0 * abs_mean.max(1e-12).log10();
    }
    -0.691 + 10.0 * (gated_sum / (gated_count as f64)).max(1e-12).log10()
}

fn resample_waveform(fine: &[f32], target_bins: usize) -> Vec<u8> {
    if fine.is_empty() || target_bins == 0 {
        return vec![0; target_bins];
    }

    let mut max_val = 0.0_f32;
    for &v in fine {
        if v > max_val {
            max_val = v;
        }
    }
    let norm = if max_val > 0.001 { max_val } else { 1.0 };

    let mut out = Vec::with_capacity(target_bins);
    for i in 0..target_bins {
        let start = (i * fine.len()) / target_bins;
        let end = (((i + 1) * fine.len()) / target_bins).max(start + 1).min(fine.len());
        let mut bucket_max = 0.0_f32;
        for &v in &fine[start..end] {
            if v > bucket_max {
                bucket_max = v;
            }
        }
        // Mild perceptual compression (sqrt) so quiet passages stay visually clear in UI
        let normalized = ((bucket_max / norm).clamp(0.0, 1.0)).powf(0.75);
        out.push((normalized * 255.0).round() as u8);
    }
    out
}
