use a7_media_core::color::extract_cover_palette_from_bytes;
use a7_media_core::downloader::parse_hls_segment_urls;
use a7_media_core::error::A7MediaError;
use a7_media_core::home_fetch::{
    extract_albums_from_value, extract_songs_from_value, extract_upnext_tracks_from_value,
};
use a7_media_core::models::{
    DownloadRequest, EngineResourceState, ProxyStreamRegistration, StreamCandidate,
};
use a7_media_core::A7MediaEngine;
use image::{ImageBuffer, Rgb};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use tempfile::tempdir;
use url::Url;

fn write_test_wav(path: &std::path::Path, freq_hz: f32, amplitude: f32, duration_sec: f32) {
    let sample_rate = 44100u32;
    let num_channels = 2u16;
    let total_frames = (sample_rate as f32 * duration_sec) as usize;
    let data_bytes = (total_frames * num_channels as usize * 2) as u32;

    let mut f = std::fs::File::create(path).unwrap();
    f.write_all(b"RIFF").unwrap();
    f.write_all(&(36 + data_bytes).to_le_bytes()).unwrap();
    f.write_all(b"WAVEfmt ").unwrap();
    f.write_all(&16u32.to_le_bytes()).unwrap();
    f.write_all(&1u16.to_le_bytes()).unwrap(); // PCM
    f.write_all(&num_channels.to_le_bytes()).unwrap();
    f.write_all(&sample_rate.to_le_bytes()).unwrap();
    f.write_all(&(sample_rate * num_channels as u32 * 2).to_le_bytes())
        .unwrap();
    f.write_all(&(num_channels * 2).to_le_bytes()).unwrap();
    f.write_all(&16u16.to_le_bytes()).unwrap();
    f.write_all(b"data").unwrap();
    f.write_all(&data_bytes.to_le_bytes()).unwrap();

    for i in 0..total_frames {
        let t = i as f32 / sample_rate as f32;
        let val = (2.0 * std::f32::consts::PI * freq_hz * t).sin() * amplitude;
        let pcm = (val.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
        let bytes = pcm.to_le_bytes();
        f.write_all(&bytes).unwrap();
        f.write_all(&bytes).unwrap();
    }
}

fn make_test_jpeg_bytes(r: u8, g: u8, b: u8) -> Vec<u8> {
    let img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_fn(32, 32, |_, _| Rgb([r, g, b]));
    let mut cursor = std::io::Cursor::new(Vec::new());
    img.write_to(&mut cursor, image::ImageFormat::Jpeg).unwrap();
    cursor.into_inner()
}

#[test]
fn rejects_html_and_tiny_files_and_validates_real_audio() {
    let dir = tempdir().unwrap();
    let engine = A7MediaEngine::new(dir.path().to_string_lossy().to_string()).unwrap();

    let html_file = dir.path().join("bad.m4a");
    std::fs::write(&html_file, "<!DOCTYPE html><html><body>403 Forbidden</body></html>".repeat(50))
        .unwrap();
    let bad_res = engine.inspect_audio_file(html_file.to_string_lossy().to_string());
    assert!(matches!(bad_res, Err(A7MediaError::InvalidMedia { .. })));

    let wav_file = dir.path().join("good.wav");
    write_test_wav(&wav_file, 440.0, 0.5, 1.0);
    let insp = engine
        .inspect_audio_file(wav_file.to_string_lossy().to_string())
        .unwrap();
    assert!(insp.is_valid);
    assert_eq!(insp.sample_rate, 44100);
    assert_eq!(insp.channels, 2);
    assert!(insp.duration_ms >= 950 && insp.duration_ms <= 1050);

    let analysis = engine
        .analyze_audio_file(wav_file.to_string_lossy().to_string(), 64, false)
        .unwrap();
    assert_eq!(analysis.waveform_peaks.len(), 64);
    assert!(analysis.waveform_peaks.iter().any(|&p| p > 0));
    assert!(analysis.peak_linear > 0.45 && analysis.peak_linear <= 0.55);
    assert!(analysis.replay_gain_db.is_finite());
}

#[test]
fn embeds_and_reads_tags_and_cover_art_on_wav() {
    let dir = tempdir().unwrap();
    let engine = A7MediaEngine::new(dir.path().to_string_lossy().to_string()).unwrap();

    let wav_file = dir.path().join("tagged.wav");
    write_test_wav(&wav_file, 330.0, 0.4, 0.6);

    let cover_path = dir.path().join("cover.jpg");
    std::fs::write(&cover_path, make_test_jpeg_bytes(220, 40, 80)).unwrap();

    engine
        .embed_audio_tags(
            wav_file.to_string_lossy().to_string(),
            "Sahra Vibes".to_string(),
            "A7 Studio".to_string(),
            Some("Midnight Tape".to_string()),
            Some(cover_path.to_string_lossy().to_string()),
        )
        .unwrap();

    let tags = engine
        .read_audio_tags(wav_file.to_string_lossy().to_string())
        .unwrap();
    assert_eq!(tags.title.as_deref(), Some("Sahra Vibes"));
    assert_eq!(tags.artist.as_deref(), Some("A7 Studio"));
    assert_eq!(tags.album.as_deref(), Some("Midnight Tape"));
    assert!(tags.has_cover_art);
}

#[test]
fn downloads_from_local_http_range_server_and_persists_in_sqlite() {
    let dir = tempdir().unwrap();
    let engine = A7MediaEngine::new(dir.path().to_string_lossy().to_string()).unwrap();

    let source_wav = dir.path().join("upstream.wav");
    write_test_wav(&source_wav, 523.25, 0.6, 1.0);
    let wav_bytes = std::fs::read(&source_wav).unwrap();

    // Minimal local HTTP server simulating upstream media download
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let bytes_clone = wav_bytes.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().take(3) {
            if let Ok(mut sock) = stream {
                let mut req_buf = [0u8; 1024];
                let _ = sock.read(&mut req_buf);
                let req_str = String::from_utf8_lossy(&req_buf);
                if req_str.starts_with("HEAD ") {
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nContent-Type: audio/wav\r\nConnection: close\r\n\r\n",
                        bytes_clone.len()
                    );
                    let _ = sock.write_all(hdr.as_bytes());
                } else {
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nContent-Type: audio/wav\r\nConnection: close\r\n\r\n",
                        bytes_clone.len()
                    );
                    let _ = sock.write_all(hdr.as_bytes());
                    let _ = sock.write_all(&bytes_clone);
                }
                let _ = sock.flush();
            }
        }
    });

    let cover_bytes = make_test_jpeg_bytes(40, 180, 240);
    let cover_path = dir.path().join("art.jpg");
    std::fs::write(&cover_path, &cover_bytes).unwrap();

    let stored = engine
        .start_download(
            DownloadRequest {
                video_id: "vid_test_001".to_string(),
                title: "A7 Test Track".to_string(),
                artist: "Test Artist".to_string(),
                album: Some("Test Album".to_string()),
                thumbnail_url: "".to_string(),
                artwork_url: None,
                existing_artwork_path: Some(cover_path.to_string_lossy().to_string()),
                mode: "audio".to_string(),
                quality: "high".to_string(),
                duration_hint_ms: 1000,
                bitrate_label_hint: Some("Lossless WAV".to_string()),
                video_quality_label_hint: None,
                audio_candidates: vec![StreamCandidate {
                    url: format!("http://{}/track.wav", addr),
                    kind: "direct".to_string(),
                    ext: "wav".to_string(),
                    quality_label: None,
                    headers: HashMap::new(),
                }],
                video_candidates: vec![],
            },
            None,
        )
        .unwrap();

    assert_eq!(stored.video_id, "vid_test_001");
    assert_eq!(stored.waveform_peaks.len(), 96);
    assert!(std::path::Path::new(&stored.audio_local_path).exists());

    let listed = engine.list_downloaded_tracks().unwrap();
    assert_eq!(listed.len(), 1);
    let found = engine.search_downloaded_tracks("A7 Test".to_string(), 10).unwrap();
    assert_eq!(found.len(), 1);

    let usage = engine.get_storage_usage().unwrap();
    assert_eq!(usage.track_count, 1);
    assert!(usage.total_bytes > 10000);
}

#[test]
fn localhost_proxy_serves_range_requests() {
    let dir = tempdir().unwrap();
    let engine = A7MediaEngine::new(dir.path().to_string_lossy().to_string()).unwrap();

    let payload = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".to_vec();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let payload_clone = payload.clone();
    std::thread::spawn(move || {
        if let Ok(mut sock) = listener.accept().map(|(s, _)| s) {
            let mut buf = [0u8; 1024];
            let _ = sock.read(&mut buf);
            let slice = &payload_clone[5..15];
            let hdr = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 5-14/{}\r\nContent-Length: {}\r\nContent-Type: audio/mp4\r\nConnection: close\r\n\r\n",
                payload_clone.len(),
                slice.len()
            );
            let _ = sock.write_all(hdr.as_bytes());
            let _ = sock.write_all(slice);
            let _ = sock.flush();
        }
    });

    let proxy_url = engine
        .register_proxy_stream(ProxyStreamRegistration {
            stream_id: "proxy_track_1".to_string(),
            upstream_url: format!("http://{}/audio.m4a", addr),
            headers: HashMap::new(),
            mime_type: "audio/mp4".to_string(),
            content_length_hint: Some(payload.len() as u64),
        })
        .unwrap();

    let mut tcp = std::net::TcpStream::connect(format!("127.0.0.1:{}", engine.proxy_port())).unwrap();
    let req = format!(
        "GET /stream/proxy_track_1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nRange: bytes=5-14\r\nConnection: close\r\n\r\n",
        engine.proxy_port()
    );
    tcp.write_all(req.as_bytes()).unwrap();
    let mut raw_resp = Vec::new();
    tcp.read_to_end(&mut raw_resp).unwrap();
    let resp_str = String::from_utf8_lossy(&raw_resp);
    assert!(proxy_url.contains("127.0.0.1"));
    assert!(resp_str.contains("206 Partial Content"));
    assert!(resp_str.ends_with("56789ABCDE"));
}

#[test]
fn migrates_legacy_manifest_and_extracts_cover_palette_and_hls_urls() {
    let dir = tempdir().unwrap();
    let engine = A7MediaEngine::new(dir.path().to_string_lossy().to_string()).unwrap();

    let legacy_audio = dir.path().join("tracks").join("legacy1.wav");
    write_test_wav(&legacy_audio, 440.0, 0.3, 0.5);

    let legacy_json = serde_json::json!([{
        "videoId": "legacy1",
        "title": "Legacy Song",
        "artist": "Old Engine",
        "thumbnail": "https://example.com/thumb.jpg",
        "artworkLocalUri": "",
        "audioLocalUri": format!("file://{}", legacy_audio.to_string_lossy()),
        "mediaType": "audio",
        "duration": 500,
        "quality": "auto",
        "bitrateLabel": "AAC Master",
        "fileSizeBytes": 44144,
        "downloadedAt": 1700000000000_i64
    }])
    .to_string();

    let imported = engine.migrate_legacy_manifest(legacy_json).unwrap();
    assert_eq!(imported, 1);

    let backfilled = engine
        .backfill_track_analysis("legacy1".to_string())
        .unwrap()
        .unwrap();
    assert_eq!(backfilled.waveform_peaks.len(), 96);

    let jpeg = make_test_jpeg_bytes(250, 50, 90);
    let palette = extract_cover_palette_from_bytes(&jpeg).unwrap();
    assert!(palette.primary_hex.starts_with('#'));

    let art_file = dir.path().join("cover_cached.jpg");
    std::fs::write(&art_file, &jpeg).unwrap();
    let cached_pal = engine
        .extract_cover_palette_smart(
            format!("file://{}", art_file.to_string_lossy()),
            "test_art_key".to_string(),
        )
        .unwrap();
    assert_eq!(cached_pal.primary_hex, palette.primary_hex);
    // Second call hits SQLite cache even if source path changes
    let hit_pal = engine
        .extract_cover_palette_smart(
            "file:///nonexistent_path.jpg".to_string(),
            "test_art_key".to_string(),
        )
        .unwrap();
    assert_eq!(hit_pal.primary_hex, palette.primary_hex);
    assert_eq!(hit_pal.top_left_hex, palette.top_left_hex);

    // Beige cover with tiny 4% blue badge MUST remain warm beige (never turn blue!)
    let mut beige_img: ImageBuffer<Rgb<u8>, Vec<u8>> =
        ImageBuffer::from_fn(64, 64, |_, _| Rgb([222, 198, 164]));
    for y in 2..10 {
        for x in 50..60 {
            beige_img.put_pixel(x, y, Rgb([24, 110, 240]));
        }
    }
    let mut beige_cursor = std::io::Cursor::new(Vec::new());
    beige_img.write_to(&mut beige_cursor, image::ImageFormat::Png).unwrap();
    let beige_pal = extract_cover_palette_from_bytes(&beige_cursor.into_inner()).unwrap();
    let pr = u8::from_str_radix(&beige_pal.primary_hex[1..3], 16).unwrap();
    let pb = u8::from_str_radix(&beige_pal.primary_hex[5..7], 16).unwrap();
    assert!(pr > pb, "dominant color must stay warm beige, got {}", beige_pal.primary_hex);

    // 4-corner quadrant accuracy check: Red TL, Green TR, Gold BL, Teal BR
    let corner_img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_fn(64, 64, |x, y| {
        match (x < 32, y < 32) {
            (true, true) => Rgb([220, 40, 40]),
            (false, true) => Rgb([30, 180, 75]),
            (true, false) => Rgb([230, 185, 35]),
            (false, false) => Rgb([20, 140, 180]),
        }
    });
    let mut corner_cursor = std::io::Cursor::new(Vec::new());
    corner_img.write_to(&mut corner_cursor, image::ImageFormat::Png).unwrap();
    let corner_pal = extract_cover_palette_from_bytes(&corner_cursor.into_inner()).unwrap();
    let tl_r = u8::from_str_radix(&corner_pal.top_left_hex[1..3], 16).unwrap();
    let tr_g = u8::from_str_radix(&corner_pal.top_right_hex[3..5], 16).unwrap();
    assert!(tl_r > 180, "top_left should detect red, got {}", corner_pal.top_left_hex);
    assert!(tr_g > 140, "top_right should detect green, got {}", corner_pal.top_right_hex);

    let base = Url::parse("https://cdn.example.com/hls/master.m3u8").unwrap();
    let playlist = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:4.0,\nseg1.m4s\nhttps://other.cdn/seg2.m4s\n";
    let urls = parse_hls_segment_urls(&base, playlist);
    assert_eq!(
        urls,
        vec![
            "https://cdn.example.com/hls/init.mp4",
            "https://cdn.example.com/hls/seg1.m4s",
            "https://other.cdn/seg2.m4s"
        ]
    );

    engine.update_resource_state(EngineResourceState {
        low_power_mode: true,
        thermal_level: 2,
        in_background: false,
    });
}

#[test]
fn resolves_smart_cover_over_local_http_and_caches_in_sqlite() {
    let dir = tempdir().unwrap();
    let engine = A7MediaEngine::new(dir.path().to_string_lossy().to_string()).unwrap();

    let img: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_fn(240, 240, |_, _| Rgb([210, 60, 110]));
    let mut cursor = std::io::Cursor::new(Vec::new());
    img.write_to(&mut cursor, image::ImageFormat::Jpeg).unwrap();
    let img_bytes = cursor.into_inner();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut req_buf = [0u8; 1024];
            let _ = stream.read(&mut req_buf);
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                img_bytes.len()
            );
            let _ = stream.write_all(header.as_bytes());
            let _ = stream.write_all(&img_bytes);
        }
    });

    let url = format!("http://{addr}/cover.jpg");
    let first = engine
        .resolve_smart_cover(None, url.clone(), "Night Drive".to_string(), "A7".to_string())
        .unwrap();
    assert_eq!(first.resolved_url, url);
    assert_eq!(first.width, 240);
    assert_eq!(first.height, 240);
    assert!(first.palette.is_some());

    // Second call must hit SQLite cache directly without hitting HTTP listener
    let second = engine
        .resolve_smart_cover(None, url.clone(), "Night Drive".to_string(), "A7".to_string())
        .unwrap();
    assert_eq!(second.resolved_url, url);
    assert_eq!(second.width, 240);
    assert!(second.palette.is_some());
}

#[test]
fn persists_home_cache_taste_graph_and_ranks_quick_picks_in_rust() {
    let dir = tempdir().unwrap();
    let engine = A7MediaEngine::new(dir.path().to_string_lossy().to_string()).unwrap();

    engine
        .save_home_cache(
            "guest::all".to_string(),
            "guest".to_string(),
            "dashboard".to_string(),
            r#"{"quickPicks":[{"videoId":"v1"}]}"#.to_string(),
            1700000000000,
        )
        .unwrap();
    let cached = engine.get_home_cache("guest::all".to_string()).unwrap().unwrap();
    assert_eq!(cached.scope_key, "guest");
    assert!(cached.payload_json.contains("v1"));

    engine
        .save_taste_graph_json("guest".to_string(), r#"{"totalInteractions":5}"#.to_string(), 1700000000000)
        .unwrap();
    let tg = engine.get_taste_graph_json("guest".to_string()).unwrap().unwrap();
    assert!(tg.contains("5"));

    let qp_req = serde_json::json!({
        "candidates": [
            { "videoId": "a1", "title": "Song 1", "artist": "Cheb Khaled" },
            { "videoId": "a2", "title": "Song 2", "artist": "Cheb Khaled" },
            { "videoId": "a3", "title": "Song 3", "artist": "Cheb Khaled" },
            { "videoId": "b1", "title": "Night Chill", "artist": "Daft Punk" },
            { "videoId": "c1", "title": "Desert", "artist": "Manal" }
        ],
        "recentShownIds": ["a3"],
        "excludedIds": [],
        "seedVideoId": "",
        "seedArtist": "",
        "mood": "chill",
        "epoch": 1,
        "artistWeights": { "cheb khaled": 8.0, "daft punk": 4.0 },
        "horizonArtists": ["manal"],
        "limit": 4
    })
    .to_string();
    let picked_json = engine.score_quick_picks_json(qp_req).unwrap();
    let picked: Vec<serde_json::Value> = serde_json::from_str(&picked_json).unwrap();
    assert_eq!(picked.len(), 4);
    assert!(engine.clear_home_cache_scope("guest".to_string()).unwrap() >= 1);
}

#[test]
fn extracts_home_fetch_upnext_songs_and_albums_from_youtubei_json() {
    let upnext_json = serde_json::json!({
        "contents": [{
            "playlistPanelVideoRenderer": {
                "videoId": "seed_vid",
                "title": { "runs": [{ "text": "Seed" }] }
            }
        }, {
            "playlistPanelVideoRenderer": {
                "videoId": "up_1",
                "title": { "runs": [{ "text": "Midnight Rai" }] },
                "longBylineText": { "runs": [{ "text": "Cheb Khaled - Topic" }] },
                "lengthText": { "runs": [{ "text": "3:45" }] }
            }
        }]
    });
    let upnext = extract_upnext_tracks_from_value(&upnext_json, "seed_vid", 10);
    assert_eq!(upnext.len(), 1);
    assert_eq!(upnext[0]["videoId"], "up_1");
    assert_eq!(upnext[0]["artist"], "Cheb Khaled");
    assert_eq!(upnext[0]["duration"], 225000);

    let songs_json = serde_json::json!({
        "item": {
            "musicResponsiveListItemRenderer": {
                "playlistItemData": { "videoId": "song_1" },
                "flexColumns": [
                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Didi" }] } } },
                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Cheb Khaled" }, { "text": "3:20" }] } } }
                ],
                "thumbnail": { "musicThumbnailRenderer": { "thumbnail": { "thumbnails": [{ "url": "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj" }] } } }
            }
        }
    });
    let songs = extract_songs_from_value(&songs_json, "Fallback", 10);
    assert_eq!(songs.len(), 1);
    assert_eq!(songs[0]["videoId"], "song_1");
    assert!(songs[0]["thumbnail"].as_str().unwrap().contains("=w1200-h1200"));

    let albums_json = serde_json::json!({
        "item": {
            "musicResponsiveListItemRenderer": {
                "navigationEndpoint": { "browseEndpoint": { "browseId": "MPREb_test123" } },
                "flexColumns": [
                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Sahra" }] } } },
                    { "musicResponsiveListItemFlexColumnRenderer": { "text": { "runs": [{ "text": "Album" }, { "text": "Khaled" }, { "text": "1996" }] } } }
                ],
                "thumbnail": { "musicThumbnailRenderer": { "thumbnail": { "thumbnails": [{ "url": "https://lh3.googleusercontent.com/alb=s120" }] } } }
            }
        }
    });
    let albums = extract_albums_from_value(&albums_json, 10);
    assert_eq!(albums.len(), 1);
    assert_eq!(albums[0]["id"], "MPREb_test123");
    assert_eq!(albums[0]["year"], "1996");
}
