use crate::error::A7MediaError;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

fn clean_artist_key(raw: &str) -> String {
    let lower = raw.trim().to_lowercase();
    let stripped = lower
        .split(" feat.")
        .next()
        .unwrap_or(&lower)
        .split(" ft.")
        .next()
        .unwrap_or(&lower)
        .split(',')
        .next()
        .unwrap_or(&lower)
        .trim();
    if stripped.is_empty() || stripped == "artist" || stripped == "unknown" {
        String::new()
    } else {
        stripped.to_string()
    }
}

fn fnv1a_offset(input: &str) -> f64 {
    let mut h: u32 = 2166136261;
    for b in input.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(16777619);
    }
    ((h % 10000) as f64) / 10000.0
}

fn matches_mood(mood: &str, text: &str) -> bool {
    let lower = text.to_lowercase();
    match mood {
        "chill" => [
            "chill", "acoustic", "lofi", "lo-fi", "unplugged", "piano", "slow", "night", "ambient",
        ]
        .iter()
        .any(|kw| lower.contains(kw)),
        "workout" => [
            "workout", "phonk", "gym", "running", "cardio", "trap", "bass", "hard", "drill", "energy",
        ]
        .iter()
        .any(|kw| lower.contains(kw)),
        "energize" => [
            "dance", "pop", "upbeat", "club", "party", "electronic", "house", "afro", "hits",
        ]
        .iter()
        .any(|kw| lower.contains(kw)),
        "discover" => ["remix", "session", "live", "indie", "new", "emerging", "feat"]
            .iter()
            .any(|kw| lower.contains(kw)),
        _ => false,
    }
}

fn get_str_field(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuickPicksScoreRequest {
    #[serde(default)]
    pub candidates: Vec<Value>,
    #[serde(default)]
    pub recent_shown_ids: Vec<String>,
    #[serde(default)]
    pub excluded_ids: Vec<String>,
    #[serde(default)]
    pub seed_video_id: String,
    #[serde(default)]
    pub seed_artist: String,
    #[serde(default)]
    pub mood: String,
    #[serde(default)]
    pub epoch: i64,
    #[serde(default)]
    pub artist_weights: HashMap<String, f64>,
    #[serde(default)]
    pub horizon_artists: Vec<String>,
    #[serde(default = "default_qp_limit")]
    pub limit: usize,
}

fn default_qp_limit() -> usize {
    9
}

pub(crate) fn score_quick_picks_values(req: QuickPicksScoreRequest) -> Vec<Value> {

    let target_limit = req.limit.max(1).min(36);
    let excluded: HashSet<String> = req.excluded_ids.into_iter().collect();
    let recent: HashSet<String> = req.recent_shown_ids.into_iter().collect();
    let horizon: HashSet<String> = req
        .horizon_artists
        .iter()
        .map(|a| clean_artist_key(a))
        .filter(|a| !a.is_empty())
        .collect();
    let seed_artist_key = clean_artist_key(&req.seed_artist);

    let mut seen_ids: HashSet<String> = HashSet::with_capacity(req.candidates.len());
    struct ScoredItem {
        track: Value,
        artist_key: String,
        score: f64,
    }

    let mut scored: Vec<ScoredItem> = Vec::new();
    for (idx, track) in req.candidates.into_iter().enumerate() {
        let vid = get_str_field(&track, "videoId");
        if vid.is_empty() || vid == req.seed_video_id || excluded.contains(&vid) {
            continue;
        }
        if !seen_ids.insert(vid.clone()) {
            continue;
        }
        let raw_artist = get_str_field(&track, "artist");
        let title = get_str_field(&track, "title");
        let art_key = clean_artist_key(&raw_artist);

        let affinity = if art_key.is_empty() {
            0.0
        } else {
            *req.artist_weights.get(&art_key).unwrap_or(&0.0)
        };
        let affinity_boost = (affinity * 0.82).min(7.5);
        let horizon_bonus = if !art_key.is_empty() && horizon.contains(&art_key) {
            2.1
        } else {
            0.0
        };
        let diversity_bonus = if !art_key.is_empty() && art_key != seed_artist_key {
            1.5
        } else {
            0.3
        };
        let mood_bonus = if matches_mood(&req.mood, &format!("{title} {raw_artist}")) {
            1.8
        } else {
            0.0
        };
        let order_hint = (2.2 - (idx as f64) * 0.06).max(0.0);
        let cooldown = if recent.contains(&vid) { -14.0 } else { 0.0 };
        let spread = fnv1a_offset(&format!("{vid}::{}::{}", req.mood, req.epoch)) * 2.4;

        let final_key = if art_key.is_empty() {
            format!("artist-{idx}")
        } else {
            art_key
        };

        scored.push(ScoredItem {
            track,
            artist_key: final_key,
            score: affinity_boost
                + horizon_bonus
                + diversity_bonus
                + mood_bonus
                + order_hint
                + spread
                + cooldown,
        });
    }

    scored.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut picked: Vec<Value> = Vec::with_capacity(target_limit);
    let mut artist_counts: HashMap<String, usize> = HashMap::new();
    let mut last_artist = String::new();

    while !scored.is_empty() && picked.len() < target_limit {
        let pick_idx = scored
            .iter()
            .position(|c| c.artist_key != last_artist && *artist_counts.get(&c.artist_key).unwrap_or(&0) < 2)
            .or_else(|| scored.iter().position(|c| c.artist_key != last_artist))
            .unwrap_or(0);

        let chosen = scored.remove(pick_idx);
        *artist_counts.entry(chosen.artist_key.clone()).or_insert(0) += 1;
        last_artist = chosen.artist_key;
        picked.push(chosen.track);
    }

    picked
}

pub fn score_and_pick_quick_picks_json(request_json: &str) -> Result<String, A7MediaError> {
    let req: QuickPicksScoreRequest =
        serde_json::from_str(request_json).map_err(|e| A7MediaError::InvalidInput {
            message: format!("Invalid quick picks score request JSON: {e}"),
        })?;
    let picked = score_quick_picks_values(req);
    serde_json::to_string(&picked).map_err(|e| A7MediaError::InvalidInput {
        message: format!("Failed serializing quick picks result: {e}"),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RankHomeTracksRequest {
    #[serde(default)]
    pub discovered: Vec<Value>,
    #[serde(default)]
    pub familiar: Vec<Value>,
    #[serde(default)]
    pub excluded_ids: Vec<String>,
    #[serde(default)]
    pub artist_weights: HashMap<String, f64>,
    pub active_track: Option<Value>,
    #[serde(default)]
    pub horizon_cursor: i64,
    #[serde(default = "default_rank_limit")]
    pub limit: usize,
    #[serde(default)]
    pub familiar_quota: usize,
}

fn default_rank_limit() -> usize {
    24
}

pub(crate) fn rank_home_values(req: RankHomeTracksRequest) -> Vec<Value> {

    let target_limit = req.limit.max(1).min(80);
    let excluded: HashSet<String> = req.excluded_ids.into_iter().collect();
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut out: Vec<Value> = Vec::with_capacity(target_limit);
    let mut last_artist = String::new();

    if let Some(active) = req.active_track {
        let vid = get_str_field(&active, "videoId");
        if !vid.is_empty() {
            seen_ids.insert(vid);
            last_artist = clean_artist_key(&get_str_field(&active, "artist"));
            out.push(active);
        }
    }

    struct ScoredTrack {
        track: Value,
        artist_key: String,
        score: f64,
    }

    let mut familiar_candidates: Vec<(f64, Value)> = req
        .familiar
        .into_iter()
        .filter_map(|t| {
            let vid = get_str_field(&t, "videoId");
            if vid.is_empty() || seen_ids.contains(&vid) || excluded.contains(&vid) {
                return None;
            }
            let s = fnv1a_offset(&format!("{vid}::{}", req.horizon_cursor));
            Some((s, t))
        })
        .collect();
    familiar_candidates.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    let mut combined: Vec<ScoredTrack> = Vec::new();
    let push_candidate = |t: Value,
                          base_boost: f64,
                          seen: &mut HashSet<String>,
                          list: &mut Vec<ScoredTrack>| {
        let vid = get_str_field(&t, "videoId");
        if vid.is_empty() || excluded.contains(&vid) || !seen.insert(vid.clone()) {
            return;
        }
        let art_key = clean_artist_key(&get_str_field(&t, "artist"));
        let affinity = if art_key.is_empty() {
            0.0
        } else {
            *req.artist_weights.get(&art_key).unwrap_or(&0.0)
        };
        let spread = fnv1a_offset(&format!("{vid}::{}", req.horizon_cursor)) * 2.8;
        let final_key = if art_key.is_empty() {
            "artist".to_string()
        } else {
            art_key
        };
        list.push(ScoredTrack {
            track: t,
            artist_key: final_key,
            score: base_boost + (affinity * 1.35).min(10.0) + spread,
        });
    };

    for t in req.discovered {
        push_candidate(t, 1.5, &mut seen_ids, &mut combined);
    }
    let fam_take = req.familiar_quota.min(familiar_candidates.len());
    for (_, f) in familiar_candidates.into_iter().take(fam_take) {
        push_candidate(f, 2.8, &mut seen_ids, &mut combined);
    }

    combined.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    while !combined.is_empty() && out.len() < target_limit {
        let idx = combined
            .iter()
            .position(|c| c.artist_key != last_artist)
            .unwrap_or(0);
        let item = combined.remove(idx);
        last_artist = item.artist_key;
        out.push(item.track);
    }

    out
}

pub fn rank_home_tracks_json(request_json: &str) -> Result<String, A7MediaError> {
    let req: RankHomeTracksRequest =
        serde_json::from_str(request_json).map_err(|e| A7MediaError::InvalidInput {
            message: format!("Invalid rank home tracks request JSON: {e}"),
        })?;
    let out = rank_home_values(req);
    serde_json::to_string(&out).map_err(|e| A7MediaError::InvalidInput {
        message: format!("Failed serializing ranked home tracks: {e}"),
    })
}
