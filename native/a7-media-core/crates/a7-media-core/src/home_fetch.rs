use crate::error::A7MediaError;
use crate::home::{
    rank_home_values, score_quick_picks_values, QuickPicksScoreRequest, RankHomeTracksRequest,
};
use futures_util::future::join_all;
use reqwest::Client;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

const YOUTUBEI_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HomeBundleFetchRequest {
    #[serde(default)]
    seed_video_ids: Vec<String>,
    #[serde(default)]
    song_queries: Vec<String>,
    #[serde(default)]
    album_queries: Vec<String>,
    #[serde(default)]
    excluded_ids: Vec<String>,
    #[serde(default)]
    artist_weights: HashMap<String, f64>,
    #[serde(default)]
    horizon_artists: Vec<String>,
    #[serde(default)]
    horizon_cursor: i64,
    #[serde(default)]
    epoch: i64,
    #[serde(default)]
    mood: String,
    #[serde(default)]
    seed_video_id: String,
    #[serde(default)]
    seed_artist: String,
    #[serde(default)]
    familiar_tracks: Vec<Value>,
    #[serde(default)]
    familiar_quota: usize,
    active_track: Option<Value>,
}

fn clean_artist_label(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    for suffix in [" - Topic", " VEVO", " Official Channel", " Official Page", " Channel"] {
        if let Some(pos) = s.to_lowercase().rfind(&suffix.to_lowercase()) {
            if pos + suffix.len() == s.len() {
                s = s[..pos].trim().to_string();
            }
        }
    }
    if s.is_empty() {
        "Artist".to_string()
    } else {
        s
    }
}

fn parse_duration_ms(text: &str) -> u64 {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return 180_000;
    }
    let parts: Vec<u64> = trimmed
        .split(':')
        .filter_map(|p| p.trim().parse::<u64>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => (m * 60 + s) * 1000,
        [h, m, s] => (h * 3600 + m * 60 + s) * 1000,
        _ => 180_000,
    }
}

fn upscale_yt_avatar(url: &str) -> String {
    let mut s = url.trim().to_string();
    if s.is_empty() {
        return s;
    }
    if s.starts_with("//") {
        s = format!("https:{s}");
    } else if s.starts_with("http://") {
        s = format!("https://{}", &s[7..]);
    }
    if s.contains("sqp=") || s.contains("Signature=") {
        return s;
    }
    let find_digit_tag = |tag: &str| -> Option<(usize, usize)> {
        let path_end = s.find('?').unwrap_or(s.len());
        let path_part = &s[..path_end];
        let pos = path_part.find(tag)?;
        let after = &s[pos + tag.len()..];
        if !after.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            return None;
        }
        let end_off = after.find(|c| c == '?' || c == '&').unwrap_or(after.len());
        Some((pos, pos + tag.len() + end_off))
    };

    if let Some((start, end)) = find_digit_tag("=s") {
        return format!("{}=s1200-c-k-c0x00ffffff-no-rj{}", &s[..start], &s[end..]);
    }
    if let Some((start, end)) = find_digit_tag("=w") {
        let segment = &s[start..end];
        if segment.contains("-h") {
            let replacement = if segment.contains("-p") {
                "=w1200-h1200-p-l95-rj"
            } else {
                "=w1200-h1200-l95-rj"
            };
            return format!("{}{replacement}{}", &s[..start], &s[end..]);
        }
    }
    s
}

fn high_res_thumb(video_id: &str, raw_thumb: Option<&str>) -> String {
    if video_id.len() > 5 && !video_id.starts_with("http") {
        return format!("https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg");
    }
    raw_thumb.unwrap_or("").to_string()
}

fn web_remix_context() -> Value {
    json!({
        "client": {
            "clientName": "WEB_REMIX",
            "clientVersion": "1.20240101.01.00",
            "hl": "en",
            "gl": "US"
        }
    })
}

async fn post_youtubei_json(
    client: &Client,
    url: &str,
    payload: Value,
    timeout_ms: u64,
) -> Option<Value> {
    let body = payload.to_string();
    let req_fut = async {
        let resp = client
            .post(url)
            .header("Content-Type", "application/json")
            .header("User-Agent", YOUTUBEI_USER_AGENT)
            .header("Referer", "https://music.youtube.com/")
            .body(body)
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let bytes = resp.bytes().await.ok()?;
        serde_json::from_slice::<Value>(&bytes).ok()
    };

    tokio::time::timeout(Duration::from_millis(timeout_ms), req_fut)
        .await
        .ok()
        .flatten()
}

pub fn extract_upnext_tracks_from_value(root: &Value, seed_vid: &str, limit: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if !seed_vid.is_empty() {
        seen.insert(seed_vid.to_string());
    }

    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        if out.len() >= limit {
            break;
        }
        if let Some(it) = node.get("playlistPanelVideoRenderer") {
            let item_vid = it.get("videoId").and_then(|v| v.as_str()).unwrap_or("").trim();
            if !item_vid.is_empty() && seen.insert(item_vid.to_string()) {
                let raw_title: String = it
                    .pointer("/title/runs")
                    .and_then(|v| v.as_array())
                    .map(|runs| {
                        runs.iter()
                            .filter_map(|r| r.get("text").and_then(|t| t.as_str()))
                            .collect::<String>()
                    })
                    .unwrap_or_default();
                let raw_artist = it
                    .pointer("/longBylineText/runs/0/text")
                    .or_else(|| it.pointer("/shortBylineText/runs/0/text"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Artist");
                let dur_text = it
                    .pointer("/lengthText/runs/0/text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let raw_thumb = it
                    .pointer("/thumbnail/thumbnails")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(|u| u.as_str());

                if !raw_title.is_empty() {
                    out.push(json!({
                        "videoId": item_vid,
                        "title": raw_title,
                        "artist": clean_artist_label(raw_artist),
                        "thumbnail": high_res_thumb(item_vid, raw_thumb),
                        "duration": parse_duration_ms(dur_text),
                        "isOfficial": true,
                    }));
                }
            }
            continue;
        }

        match node {
            Value::Array(arr) => {
                for item in arr.iter().rev() {
                    stack.push(item);
                }
            }
            Value::Object(map) => {
                for v in map.values() {
                    stack.push(v);
                }
            }
            _ => {}
        }
    }
    out
}

fn is_meta_token(txt: &str) -> bool {
    let t = txt.trim().to_lowercase();
    if t.is_empty() || matches!(t.as_str(), "song" | "video" | "album" | "single" | "ep" | "•" | ",") {
        return true;
    }
    if t.contains("play") || t.contains("view") {
        return true;
    }
    // Check mm:ss or 4-digit year
    let parts: Vec<&str> = t.split(':').collect();
    if parts.len() == 2 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())) {
        return true;
    }
    false
}

pub fn extract_songs_from_value(root: &Value, fallback_artist: &str, limit: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut stack = vec![root];

    while let Some(node) = stack.pop() {
        if out.len() >= limit {
            break;
        }
        if let Some(it) = node.get("musicResponsiveListItemRenderer") {
            let vid = it
                .pointer("/playlistItemData/videoId")
                .or_else(|| {
                    it.pointer("/overlay/musicItemThumbnailOverlayRenderer/content/musicPlayButtonRenderer/playNavigationEndpoint/watchEndpoint/videoId")
                })
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();

            if !vid.is_empty() && seen.insert(vid.to_string()) {
                let title = it
                    .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let col1_runs = it
                    .pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs")
                    .and_then(|v| v.as_array());

                let mut artist_text = fallback_artist.to_string();
                let mut channel_id: Option<String> = None;
                let mut dur_text = String::new();
                let mut album_title: Option<String> = None;
                let mut album_id: Option<String> = None;

                if let Some(runs) = col1_runs {
                    for r in runs {
                        let txt = r.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
                        if txt.is_empty() {
                            continue;
                        }
                        let browse_id = r
                            .pointer("/navigationEndpoint/browseEndpoint/browseId")
                            .and_then(|v| v.as_str());
                        if let Some(bid) = browse_id {
                            if bid.starts_with("MPREb_") && album_id.is_none() {
                                album_id = Some(bid.to_string());
                                album_title = Some(txt.to_string());
                                continue;
                            }
                        }
                        let colon_parts: Vec<&str> = txt.split(':').collect();
                        if (colon_parts.len() == 2 || colon_parts.len() == 3)
                            && colon_parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
                        {
                            if dur_text.is_empty() {
                                dur_text = txt.to_string();
                            }
                            continue;
                        }
                        if artist_text == fallback_artist && !is_meta_token(txt) {
                            artist_text = clean_artist_label(txt);
                            channel_id = browse_id.map(|s| s.to_string());
                        }
                    }
                }

                let raw_cover = it
                    .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.last())
                    .and_then(|t| t.get("url"))
                    .and_then(|u| u.as_str())
                    .unwrap_or("");
                let thumbnail = if raw_cover.is_empty() {
                    high_res_thumb(vid, None)
                } else {
                    upscale_yt_avatar(raw_cover)
                };

                if !title.is_empty() {
                    out.push(json!({
                        "videoId": vid,
                        "title": title,
                        "artist": artist_text,
                        "thumbnail": thumbnail,
                        "duration": parse_duration_ms(&dur_text),
                        "album": album_title,
                        "albumId": album_id,
                        "channelId": channel_id,
                        "category": "youtube",
                        "type": "track",
                        "isOfficial": true,
                    }));
                }
            }
            continue;
        }

        match node {
            Value::Array(arr) => {
                for item in arr.iter().rev() {
                    stack.push(item);
                }
            }
            Value::Object(map) => {
                for v in map.values() {
                    stack.push(v);
                }
            }
            _ => {}
        }
    }
    out
}

pub fn extract_albums_from_value(root: &Value, limit: usize) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut stack = vec![root];

    while let Some(node) = stack.pop() {
        if out.len() >= limit {
            break;
        }
        if let Some(it) = node.get("musicResponsiveListItemRenderer") {
            let b_id = it
                .pointer("/navigationEndpoint/browseEndpoint/browseId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let title = it
                .pointer("/flexColumns/0/musicResponsiveListItemFlexColumnRenderer/text/runs/0/text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let runs = it
                .pointer("/flexColumns/1/musicResponsiveListItemFlexColumnRenderer/text/runs")
                .and_then(|v| v.as_array());

            let mut sub_text = String::new();
            let mut artist_part: Option<String> = None;
            let mut year = "2024".to_string();

            if let Some(rlist) = runs {
                for r in rlist {
                    let txt = r.get("text").and_then(|v| v.as_str()).unwrap_or("");
                    sub_text.push_str(txt);
                    let trimmed = txt.trim();
                    if trimmed.len() == 4
                        && (trimmed.starts_with("19") || trimmed.starts_with("20"))
                        && trimmed.chars().all(|c| c.is_ascii_digit())
                    {
                        year = trimmed.to_string();
                        continue;
                    }
                    if artist_part.is_none() && !is_meta_token(trimmed) {
                        artist_part = Some(clean_artist_label(trimmed));
                    }
                }
            }

            let raw_cover = it
                .pointer("/thumbnail/musicThumbnailRenderer/thumbnail/thumbnails")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|u| u.as_str())
                .unwrap_or("");
            let cover = upscale_yt_avatar(raw_cover);

            if !b_id.is_empty() && !title.is_empty() && !cover.is_empty() && seen.insert(b_id.to_string())
            {
                let kind = if sub_text.to_lowercase().contains("ep") {
                    "ep"
                } else {
                    "album"
                };
                out.push(json!({
                    "id": b_id,
                    "title": title,
                    "artist": artist_part,
                    "year": year,
                    "cover": cover,
                    "type": kind,
                }));
            }
            continue;
        }

        match node {
            Value::Array(arr) => {
                for item in arr.iter().rev() {
                    stack.push(item);
                }
            }
            Value::Object(map) => {
                for v in map.values() {
                    stack.push(v);
                }
            }
            _ => {}
        }
    }
    out
}

pub async fn fetch_home_bundle_async(
    client: &Client,
    request_json: &str,
) -> Result<String, A7MediaError> {
    let req: HomeBundleFetchRequest =
        serde_json::from_str(request_json).map_err(|e| A7MediaError::InvalidInput {
            message: format!("Invalid fetch home bundle request JSON: {e}"),
        })?;

    let upnext_futs = req.seed_video_ids.iter().take(2).map(|vid| {
        let vid_owned = vid.clone();
        let cl = client.clone();
        async move {
            let body = json!({
                "context": web_remix_context(),
                "videoId": vid_owned,
                "playlistId": format!("RDAMVM{vid_owned}"),
                "isAudioOnly": true,
                "enablePersistentPlaylistPanel": true,
            });
            let data = post_youtubei_json(
                &cl,
                "https://music.youtube.com/youtubei/v1/next",
                body,
                3400,
            )
            .await;
            match data {
                Some(v) => extract_upnext_tracks_from_value(&v, &vid_owned, 14),
                None => Vec::new(),
            }
        }
    });

    let song_futs = req.song_queries.iter().take(3).map(|q| {
        let q_owned = q.clone();
        let cl = client.clone();
        async move {
            if q_owned.trim().len() < 2 {
                return Vec::new();
            }
            let body = json!({
                "context": web_remix_context(),
                "query": q_owned,
                "params": "EgWKAQIIAWoKEAkQChADEAUQBA%3D%3D",
            });
            let data = post_youtubei_json(
                &cl,
                "https://music.youtube.com/youtubei/v1/search",
                body,
                3400,
            )
            .await;
            match data {
                Some(v) => extract_songs_from_value(&v, &q_owned, 14),
                None => Vec::new(),
            }
        }
    });

    let album_futs = req.album_queries.iter().take(2).map(|q| {
        let q_owned = q.clone();
        let cl = client.clone();
        async move {
            if q_owned.trim().len() < 2 {
                return Vec::new();
            }
            let body = json!({
                "context": web_remix_context(),
                "query": q_owned,
                "params": "EgWKAQIYAWoKEAkQChADEAUQBA%3D%3D",
            });
            let data = post_youtubei_json(
                &cl,
                "https://music.youtube.com/youtubei/v1/search",
                body,
                3400,
            )
            .await;
            match data {
                Some(v) => extract_albums_from_value(&v, 14),
                None => Vec::new(),
            }
        }
    });

    let (upnext_batches, song_batches, album_batches) =
        tokio::join!(join_all(upnext_futs), join_all(song_futs), join_all(album_futs));

    let hero_raw: Vec<Value> = upnext_batches
        .into_iter()
        .flatten()
        .chain(song_batches.first().cloned().into_iter().flatten())
        .collect();
    let explore_raw: Vec<Value> = song_batches.get(1).cloned().unwrap_or_default();
    let unheard_raw: Vec<Value> = song_batches.get(2).cloned().unwrap_or_default();

    let hero_tracks = rank_home_values(RankHomeTracksRequest {
        discovered: hero_raw.clone(),
        familiar: req.familiar_tracks.clone(),
        excluded_ids: req.excluded_ids.clone(),
        artist_weights: req.artist_weights.clone(),
        active_track: req.active_track.clone(),
        horizon_cursor: req.horizon_cursor,
        limit: 24,
        familiar_quota: req.familiar_quota,
    });

    let blended_explore = rank_home_values(RankHomeTracksRequest {
        discovered: [explore_raw, unheard_raw.clone()].concat(),
        familiar: Vec::new(),
        excluded_ids: req.excluded_ids.clone(),
        artist_weights: req.artist_weights.clone(),
        active_track: None,
        horizon_cursor: req.horizon_cursor,
        limit: 24,
        familiar_quota: 0,
    });

    let blended_unheard = rank_home_values(RankHomeTracksRequest {
        discovered: unheard_raw,
        familiar: Vec::new(),
        excluded_ids: req.excluded_ids.clone(),
        artist_weights: req.artist_weights.clone(),
        active_track: None,
        horizon_cursor: req.horizon_cursor,
        limit: 18,
        familiar_quota: 0,
    });

    let mut qp_pool: Vec<Value> = Vec::new();
    qp_pool.extend(blended_unheard.iter().cloned());
    qp_pool.extend(blended_explore.iter().cloned());
    qp_pool.extend(hero_tracks.iter().cloned());
    qp_pool.extend(req.familiar_tracks.into_iter());

    let quick_picks = score_quick_picks_values(QuickPicksScoreRequest {
        candidates: qp_pool,
        recent_shown_ids: Vec::new(),
        excluded_ids: req.excluded_ids,
        seed_video_id: req.seed_video_id,
        seed_artist: req.seed_artist,
        mood: req.mood,
        epoch: req.epoch,
        artist_weights: req.artist_weights,
        horizon_artists: req.horizon_artists,
        limit: 9,
    });

    // Interleave & deduplicate albums
    let mut albums = Vec::new();
    let mut seen_album_ids = HashSet::new();
    let max_len = album_batches.iter().map(|b| b.len()).max().unwrap_or(0);
    for i in 0..max_len {
        for batch in &album_batches {
            if let Some(item) = batch.get(i) {
                let aid = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
                if !aid.is_empty() && seen_album_ids.insert(aid.to_string()) {
                    albums.push(item.clone());
                    if albums.len() >= 20 {
                        break;
                    }
                }
            }
        }
        if albums.len() >= 20 {
            break;
        }
    }

    Ok(json!({
        "heroTracks": hero_tracks,
        "quickPicks": quick_picks,
        "exploreTracks": blended_explore,
        "unheardTracks": blended_unheard,
        "albums": albums,
    })
    .to_string())
}
