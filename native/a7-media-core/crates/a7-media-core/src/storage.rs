use crate::error::A7MediaError;
use crate::models::{
    CoverPalette, HomeCacheEntry, ResolvedCover, StorageUsage, StoredTrack,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub struct MediaStorage {
    conn: Mutex<Connection>,
    tracks_dir: PathBuf,
    tmp_dir: PathBuf,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyManifestItem {
    video_id: Option<String>,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    thumbnail: Option<String>,
    artwork_local_uri: Option<String>,
    audio_local_uri: Option<String>,
    video_local_uri: Option<String>,
    media_type: Option<String>,
    duration: Option<u64>,
    quality: Option<String>,
    bitrate_label: Option<String>,
    video_quality_label: Option<String>,
    audio_file_size_bytes: Option<u64>,
    video_file_size_bytes: Option<u64>,
    file_size_bytes: Option<u64>,
    downloaded_at: Option<i64>,
}

impl MediaStorage {
    pub fn open(base_dir: &Path) -> Result<Self, A7MediaError> {
        let tracks_dir = base_dir.join("tracks");
        let tmp_dir = base_dir.join("tmp");
        std::fs::create_dir_all(&tracks_dir)?;
        std::fs::create_dir_all(&tmp_dir)?;

        let db_path = base_dir.join("a7_library.db");
        let conn = Connection::open(db_path)?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -8000;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS tracks (
                video_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                album TEXT,
                thumbnail_url TEXT NOT NULL DEFAULT '',
                artwork_local_path TEXT NOT NULL DEFAULT '',
                audio_local_path TEXT NOT NULL DEFAULT '',
                video_local_path TEXT,
                media_type TEXT NOT NULL DEFAULT 'audio',
                duration_ms INTEGER NOT NULL DEFAULT 0,
                quality TEXT NOT NULL DEFAULT 'auto',
                bitrate_label TEXT NOT NULL DEFAULT 'AAC Master',
                video_quality_label TEXT,
                audio_size_bytes INTEGER NOT NULL DEFAULT 0,
                video_size_bytes INTEGER NOT NULL DEFAULT 0,
                file_size_bytes INTEGER NOT NULL DEFAULT 0,
                downloaded_at_ms INTEGER NOT NULL DEFAULT 0,
                codec TEXT NOT NULL DEFAULT 'aac',
                sample_rate INTEGER NOT NULL DEFAULT 44100,
                waveform_blob BLOB NOT NULL DEFAULT X'',
                integrated_lufs REAL NOT NULL DEFAULT -14.0,
                replay_gain_db REAL NOT NULL DEFAULT 0.0,
                peak_linear REAL NOT NULL DEFAULT 1.0
            );

            CREATE INDEX IF NOT EXISTS idx_tracks_downloaded_at ON tracks(downloaded_at_ms DESC);
            CREATE INDEX IF NOT EXISTS idx_tracks_search ON tracks(title, artist);

            CREATE TABLE IF NOT EXISTS download_jobs (
                video_id TEXT PRIMARY KEY,
                request_json TEXT NOT NULL,
                temp_part_path TEXT NOT NULL,
                active_url TEXT NOT NULL DEFAULT '',
                media_kind TEXT NOT NULL DEFAULT 'audio',
                written_bytes INTEGER NOT NULL DEFAULT 0,
                total_bytes INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'paused',
                updated_at_ms INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS engine_kv (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS cover_palettes (
                cache_key TEXT PRIMARY KEY,
                primary_hex TEXT NOT NULL,
                secondary_hex TEXT NOT NULL,
                accent_hex TEXT NOT NULL,
                is_dark INTEGER NOT NULL DEFAULT 1,
                updated_at_ms INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS cover_palettes_v2 (
                cache_key TEXT PRIMARY KEY,
                primary_hex TEXT NOT NULL,
                secondary_hex TEXT NOT NULL,
                accent_hex TEXT NOT NULL,
                top_left_hex TEXT NOT NULL,
                top_right_hex TEXT NOT NULL,
                bottom_left_hex TEXT NOT NULL,
                bottom_right_hex TEXT NOT NULL,
                is_dark INTEGER NOT NULL DEFAULT 1,
                updated_at_ms INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS resolved_covers (
                cache_key TEXT PRIMARY KEY,
                resolved_url TEXT NOT NULL,
                source_kind TEXT NOT NULL DEFAULT 'direct',
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                updated_at_ms INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS home_feed_cache (
                composite_key TEXT PRIMARY KEY,
                scope_key TEXT NOT NULL,
                kind TEXT NOT NULL DEFAULT 'dashboard',
                payload_json TEXT NOT NULL,
                generated_at_ms INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_home_cache_scope ON home_feed_cache(scope_key);

            CREATE TABLE IF NOT EXISTS taste_graphs (
                scope_key TEXT PRIMARY KEY,
                graph_json TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL DEFAULT 0
            );
            ",
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
            tracks_dir,
            tmp_dir,
        })
    }

    pub fn tracks_dir(&self) -> &Path {
        &self.tracks_dir
    }

    pub fn tmp_dir(&self) -> &Path {
        &self.tmp_dir
    }

    pub fn upsert_track(&self, track: &StoredTrack) -> Result<(), A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.execute(
            "
            INSERT INTO tracks (
                video_id, title, artist, album, thumbnail_url,
                artwork_local_path, audio_local_path, video_local_path, media_type,
                duration_ms, quality, bitrate_label, video_quality_label,
                audio_size_bytes, video_size_bytes, file_size_bytes, downloaded_at_ms,
                codec, sample_rate, waveform_blob, integrated_lufs, replay_gain_db, peak_linear
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?17,
                ?18, ?19, ?20, ?21, ?22, ?23
            )
            ON CONFLICT(video_id) DO UPDATE SET
                title = excluded.title,
                artist = excluded.artist,
                album = excluded.album,
                thumbnail_url = excluded.thumbnail_url,
                artwork_local_path = excluded.artwork_local_path,
                audio_local_path = excluded.audio_local_path,
                video_local_path = excluded.video_local_path,
                media_type = excluded.media_type,
                duration_ms = excluded.duration_ms,
                quality = excluded.quality,
                bitrate_label = excluded.bitrate_label,
                video_quality_label = excluded.video_quality_label,
                audio_size_bytes = excluded.audio_size_bytes,
                video_size_bytes = excluded.video_size_bytes,
                file_size_bytes = excluded.file_size_bytes,
                downloaded_at_ms = excluded.downloaded_at_ms,
                codec = excluded.codec,
                sample_rate = excluded.sample_rate,
                waveform_blob = excluded.waveform_blob,
                integrated_lufs = excluded.integrated_lufs,
                replay_gain_db = excluded.replay_gain_db,
                peak_linear = excluded.peak_linear
            ",
            params![
                track.video_id,
                track.title,
                track.artist,
                track.album,
                track.thumbnail_url,
                track.artwork_local_path,
                track.audio_local_path,
                track.video_local_path,
                track.media_type,
                track.duration_ms as i64,
                track.quality,
                track.bitrate_label,
                track.video_quality_label,
                track.audio_size_bytes as i64,
                track.video_size_bytes as i64,
                track.file_size_bytes as i64,
                track.downloaded_at_ms,
                track.codec,
                track.sample_rate as i64,
                track.waveform_peaks,
                track.integrated_lufs,
                track.replay_gain_db,
                track.peak_linear,
            ],
        )?;
        Ok(())
    }

    pub fn get_track(&self, video_id: &str) -> Result<Option<StoredTrack>, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        let mut stmt = conn.prepare_cached(
            "
            SELECT
                video_id, title, artist, album, thumbnail_url,
                artwork_local_path, audio_local_path, video_local_path, media_type,
                duration_ms, quality, bitrate_label, video_quality_label,
                audio_size_bytes, video_size_bytes, file_size_bytes, downloaded_at_ms,
                codec, sample_rate, waveform_blob, integrated_lufs, replay_gain_db, peak_linear
            FROM tracks WHERE video_id = ?1
            ",
        )?;
        stmt.query_row(params![video_id], row_to_stored_track)
            .optional()
            .map_err(Into::into)
    }

    pub fn list_tracks(&self) -> Result<Vec<StoredTrack>, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        let mut stmt = conn.prepare_cached(
            "
            SELECT
                video_id, title, artist, album, thumbnail_url,
                artwork_local_path, audio_local_path, video_local_path, media_type,
                duration_ms, quality, bitrate_label, video_quality_label,
                audio_size_bytes, video_size_bytes, file_size_bytes, downloaded_at_ms,
                codec, sample_rate, waveform_blob, integrated_lufs, replay_gain_db, peak_linear
            FROM tracks ORDER BY downloaded_at_ms DESC
            ",
        )?;
        let rows = stmt.query_map([], row_to_stored_track)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Fast indexed local search ready for Step 2 offline & library instant filtering.
    pub fn search_tracks(&self, query: &str, limit: usize) -> Result<Vec<StoredTrack>, A7MediaError> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return self.list_tracks();
        }
        let pattern = format!("%{}%", trimmed.replace('%', "\\%").replace('_', "\\_"));
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        let mut stmt = conn.prepare_cached(
            "
            SELECT
                video_id, title, artist, album, thumbnail_url,
                artwork_local_path, audio_local_path, video_local_path, media_type,
                duration_ms, quality, bitrate_label, video_quality_label,
                audio_size_bytes, video_size_bytes, file_size_bytes, downloaded_at_ms,
                codec, sample_rate, waveform_blob, integrated_lufs, replay_gain_db, peak_linear
            FROM tracks
            WHERE title LIKE ?1 ESCAPE '\\'
               OR artist LIKE ?1 ESCAPE '\\'
               OR COALESCE(album, '') LIKE ?1 ESCAPE '\\'
            ORDER BY downloaded_at_ms DESC
            LIMIT ?2
            ",
        )?;
        let rows = stmt.query_map(params![pattern, limit.max(1) as i64], row_to_stored_track)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn delete_tracks(&self, video_ids: &[String]) -> Result<u64, A7MediaError> {
        if video_ids.is_empty() {
            return Ok(0);
        }
        let mut deleted_count = 0u64;
        for id in video_ids {
            if let Some(track) = self.get_track(id)? {
                remove_file_if_present(&track.audio_local_path);
                if let Some(ref v) = track.video_local_path {
                    remove_file_if_present(v);
                }
                remove_file_if_present(&track.artwork_local_path);
                let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
                    message: "Storage mutex poisoned".to_string(),
                })?;
                deleted_count += conn.execute("DELETE FROM tracks WHERE video_id = ?1", params![id])? as u64;
                let _ = conn.execute("DELETE FROM download_jobs WHERE video_id = ?1", params![id]);
            }
        }
        Ok(deleted_count)
    }

    pub fn clear_all(&self) -> Result<(), A7MediaError> {
        {
            let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
                message: "Storage mutex poisoned".to_string(),
            })?;
            conn.execute_batch("DELETE FROM tracks; DELETE FROM download_jobs;")?;
        }
        let _ = std::fs::remove_dir_all(&self.tracks_dir);
        let _ = std::fs::remove_dir_all(&self.tmp_dir);
        std::fs::create_dir_all(&self.tracks_dir)?;
        std::fs::create_dir_all(&self.tmp_dir)?;
        Ok(())
    }

    pub fn get_storage_usage(&self) -> Result<StorageUsage, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        let (total_bytes, track_count): (i64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(file_size_bytes), 0), COUNT(*) FROM tracks",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok(StorageUsage {
            total_bytes: total_bytes.max(0) as u64,
            track_count: track_count.max(0) as u64,
        })
    }

    pub fn save_paused_job(
        &self,
        video_id: &str,
        request_json: &str,
        temp_part_path: &str,
        active_url: &str,
        media_kind: &str,
        written_bytes: u64,
        total_bytes: u64,
        status: &str,
        updated_at_ms: i64,
    ) -> Result<(), A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.execute(
            "
            INSERT INTO download_jobs (
                video_id, request_json, temp_part_path, active_url, media_kind,
                written_bytes, total_bytes, status, updated_at_ms
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(video_id) DO UPDATE SET
                request_json = excluded.request_json,
                temp_part_path = excluded.temp_part_path,
                active_url = excluded.active_url,
                media_kind = excluded.media_kind,
                written_bytes = excluded.written_bytes,
                total_bytes = excluded.total_bytes,
                status = excluded.status,
                updated_at_ms = excluded.updated_at_ms
            ",
            params![
                video_id,
                request_json,
                temp_part_path,
                active_url,
                media_kind,
                written_bytes as i64,
                total_bytes as i64,
                status,
                updated_at_ms,
            ],
        )?;
        Ok(())
    }

    pub fn load_paused_job(&self, video_id: &str) -> Result<Option<(String, String, String, String, u64, u64)>, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.query_row(
            "SELECT request_json, temp_part_path, active_url, media_kind, written_bytes, total_bytes FROM download_jobs WHERE video_id = ?1",
            params![video_id],
            |row| {
                let written: i64 = row.get(4)?;
                let total: i64 = row.get(5)?;
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    written.max(0) as u64,
                    total.max(0) as u64,
                ))
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn remove_job(&self, video_id: &str) -> Result<(), A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.execute("DELETE FROM download_jobs WHERE video_id = ?1", params![video_id])?;
        Ok(())
    }

    pub fn get_cover_palette(&self, cache_key: &str) -> Result<Option<CoverPalette>, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.query_row(
            "SELECT primary_hex, secondary_hex, accent_hex, top_left_hex, top_right_hex, bottom_left_hex, bottom_right_hex, is_dark FROM cover_palettes_v2 WHERE cache_key = ?1",
            params![cache_key],
            |row| {
                let is_dark_int: i64 = row.get(7)?;
                Ok(CoverPalette {
                    primary_hex: row.get(0)?,
                    secondary_hex: row.get(1)?,
                    accent_hex: row.get(2)?,
                    top_left_hex: row.get(3)?,
                    top_right_hex: row.get(4)?,
                    bottom_left_hex: row.get(5)?,
                    bottom_right_hex: row.get(6)?,
                    is_dark: is_dark_int != 0,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn save_cover_palette(
        &self,
        cache_key: &str,
        palette: &CoverPalette,
        updated_at_ms: i64,
    ) -> Result<(), A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.execute(
            "
            INSERT INTO cover_palettes_v2 (
                cache_key, primary_hex, secondary_hex, accent_hex,
                top_left_hex, top_right_hex, bottom_left_hex, bottom_right_hex,
                is_dark, updated_at_ms
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(cache_key) DO UPDATE SET
                primary_hex = excluded.primary_hex,
                secondary_hex = excluded.secondary_hex,
                accent_hex = excluded.accent_hex,
                top_left_hex = excluded.top_left_hex,
                top_right_hex = excluded.top_right_hex,
                bottom_left_hex = excluded.bottom_left_hex,
                bottom_right_hex = excluded.bottom_right_hex,
                is_dark = excluded.is_dark,
                updated_at_ms = excluded.updated_at_ms
            ",
            params![
                cache_key,
                palette.primary_hex,
                palette.secondary_hex,
                palette.accent_hex,
                palette.top_left_hex,
                palette.top_right_hex,
                palette.bottom_left_hex,
                palette.bottom_right_hex,
                if palette.is_dark { 1 } else { 0 },
                updated_at_ms,
            ],
        )?;
        Ok(())
    }

    pub fn get_resolved_cover(
        &self,
        cache_key: &str,
    ) -> Result<Option<(ResolvedCover, i64)>, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.query_row(
            "SELECT cache_key, resolved_url, source_kind, width, height, updated_at_ms FROM resolved_covers WHERE cache_key = ?1",
            params![cache_key],
            |row| {
                let w: i64 = row.get(3)?;
                let h: i64 = row.get(4)?;
                let updated_at_ms: i64 = row.get(5)?;
                Ok((
                    ResolvedCover {
                        cache_key: row.get(0)?,
                        resolved_url: row.get(1)?,
                        source_kind: row.get(2)?,
                        width: w.max(0) as u32,
                        height: h.max(0) as u32,
                        palette: None,
                    },
                    updated_at_ms,
                ))
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn save_resolved_cover(
        &self,
        cover: &ResolvedCover,
        updated_at_ms: i64,
    ) -> Result<(), A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.execute(
            "
            INSERT INTO resolved_covers (cache_key, resolved_url, source_kind, width, height, updated_at_ms)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            ON CONFLICT(cache_key) DO UPDATE SET
                resolved_url = excluded.resolved_url,
                source_kind = excluded.source_kind,
                width = excluded.width,
                height = excluded.height,
                updated_at_ms = excluded.updated_at_ms
            ",
            params![
                cover.cache_key,
                cover.resolved_url,
                cover.source_kind,
                cover.width as i64,
                cover.height as i64,
                updated_at_ms,
            ],
        )?;
        Ok(())
    }

    pub fn get_home_cache(
        &self,
        composite_key: &str,
    ) -> Result<Option<HomeCacheEntry>, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.query_row(
            "SELECT composite_key, scope_key, kind, payload_json, generated_at_ms FROM home_feed_cache WHERE composite_key = ?1",
            params![composite_key],
            |row| {
                Ok(HomeCacheEntry {
                    composite_key: row.get(0)?,
                    scope_key: row.get(1)?,
                    kind: row.get(2)?,
                    payload_json: row.get(3)?,
                    generated_at_ms: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn save_home_cache(&self, entry: &HomeCacheEntry) -> Result<(), A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.execute(
            "
            INSERT INTO home_feed_cache (composite_key, scope_key, kind, payload_json, generated_at_ms)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(composite_key) DO UPDATE SET
                scope_key = excluded.scope_key,
                kind = excluded.kind,
                payload_json = excluded.payload_json,
                generated_at_ms = excluded.generated_at_ms
            ",
            params![
                entry.composite_key,
                entry.scope_key,
                entry.kind,
                entry.payload_json,
                entry.generated_at_ms,
            ],
        )?;
        Ok(())
    }

    pub fn clear_home_cache_scope(&self, scope_key: &str) -> Result<u64, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        let deleted = conn.execute(
            "DELETE FROM home_feed_cache WHERE scope_key = ?1",
            params![scope_key],
        )?;
        Ok(deleted as u64)
    }

    pub fn get_taste_graph_json(&self, scope_key: &str) -> Result<Option<String>, A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.query_row(
            "SELECT graph_json FROM taste_graphs WHERE scope_key = ?1",
            params![scope_key],
            |row| row.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn save_taste_graph_json(
        &self,
        scope_key: &str,
        graph_json: &str,
        updated_at_ms: i64,
    ) -> Result<(), A7MediaError> {
        let conn = self.conn.lock().map_err(|_| A7MediaError::Database {
            message: "Storage mutex poisoned".to_string(),
        })?;
        conn.execute(
            "
            INSERT INTO taste_graphs (scope_key, graph_json, updated_at_ms)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(scope_key) DO UPDATE SET
                graph_json = excluded.graph_json,
                updated_at_ms = excluded.updated_at_ms
            ",
            params![scope_key, graph_json, updated_at_ms],
        )?;
        Ok(())
    }

    /// Idempotent one-time migrator for legacy `a7flow_manifest.json` records.
    pub fn migrate_legacy_manifest_json(&self, manifest_json: &str) -> Result<u64, A7MediaError> {
        let items: Vec<LegacyManifestItem> = serde_json::from_str(manifest_json).map_err(|e| {
            A7MediaError::InvalidInput {
                message: format!("Invalid legacy manifest JSON: {e}"),
            }
        })?;

        let mut imported = 0u64;
        for item in items {
            let Some(video_id) = item.video_id.filter(|v| !v.trim().is_empty()) else {
                continue;
            };
            if self.get_track(&video_id)?.is_some() {
                continue;
            }

            let audio_path = strip_file_scheme(item.audio_local_uri.as_deref().unwrap_or(""));
            let video_path = item
                .video_local_uri
                .as_deref()
                .map(strip_file_scheme)
                .filter(|p| !p.is_empty() && Path::new(p).exists());
            let audio_exists = !audio_path.is_empty() && Path::new(&audio_path).exists();

            if !audio_exists && video_path.is_none() {
                continue;
            }

            let art_path = strip_file_scheme(item.artwork_local_uri.as_deref().unwrap_or(""));
            let valid_art = if !art_path.is_empty() && Path::new(&art_path).exists() {
                art_path
            } else {
                String::new()
            };

            let resolved_audio = if audio_exists { audio_path } else { String::new() };
            let media_type = match (audio_exists, video_path.is_some()) {
                (true, true) => "full",
                (false, true) => "video",
                _ => item.media_type.as_deref().unwrap_or("audio"),
            }
            .to_string();

            let audio_bytes = if audio_exists {
                std::fs::metadata(&resolved_audio).map(|m| m.len()).unwrap_or(0)
            } else {
                item.audio_file_size_bytes.unwrap_or(0)
            };
            let video_bytes = if let Some(ref vp) = video_path {
                std::fs::metadata(vp).map(|m| m.len()).unwrap_or(0)
            } else {
                item.video_file_size_bytes.unwrap_or(0)
            };

            let shared = video_path
                .as_ref()
                .map(|vp| vp == &resolved_audio)
                .unwrap_or(false);
            let total_bytes = if shared {
                video_bytes
            } else {
                audio_bytes + video_bytes
            }
            .max(item.file_size_bytes.unwrap_or(0));

            let stored = StoredTrack {
                video_id,
                title: item.title.unwrap_or_else(|| "Track".to_string()),
                artist: item.artist.unwrap_or_else(|| "Artist".to_string()),
                album: item.album,
                thumbnail_url: item.thumbnail.unwrap_or_default(),
                artwork_local_path: valid_art,
                audio_local_path: resolved_audio,
                video_local_path: video_path,
                media_type,
                duration_ms: item.duration.unwrap_or(180_000),
                quality: item.quality.unwrap_or_else(|| "auto".to_string()),
                bitrate_label: item.bitrate_label.unwrap_or_else(|| "AAC Master".to_string()),
                video_quality_label: item.video_quality_label,
                audio_size_bytes: if shared { 0 } else { audio_bytes },
                video_size_bytes: video_bytes,
                file_size_bytes: total_bytes,
                downloaded_at_ms: item.downloaded_at.unwrap_or(0),
                codec: "aac".to_string(),
                sample_rate: 44100,
                waveform_peaks: Vec::new(),
                integrated_lufs: -14.0,
                replay_gain_db: 0.0,
                peak_linear: 1.0,
            };
            self.upsert_track(&stored)?;
            imported += 1;
        }

        Ok(imported)
    }

    /// Background self-healing check: removes missing local paths or populates missing analysis lazily.
    pub fn prune_missing_files(&self) -> Result<u64, A7MediaError> {
        let tracks = self.list_tracks()?;
        let mut changed = 0u64;
        for mut track in tracks {
            let audio_ok = !track.audio_local_path.is_empty()
                && Path::new(&track.audio_local_path).exists();
            let video_ok = track
                .video_local_path
                .as_ref()
                .map(|p| !p.is_empty() && Path::new(p).exists())
                .unwrap_or(false);
            if !audio_ok && !video_ok {
                self.delete_tracks(&[track.video_id])?;
                changed += 1;
                continue;
            }
            let mut dirty = false;
            if !audio_ok && !track.audio_local_path.is_empty() {
                track.audio_local_path.clear();
                track.audio_size_bytes = 0;
                dirty = true;
            }
            if !video_ok && track.video_local_path.is_some() {
                track.video_local_path = None;
                track.video_size_bytes = 0;
                dirty = true;
            }
            if !track.artwork_local_path.is_empty() && !Path::new(&track.artwork_local_path).exists() {
                track.artwork_local_path.clear();
                dirty = true;
            }
            if dirty {
                track.media_type = match (audio_ok, video_ok) {
                    (true, true) => "full",
                    (false, true) => "video",
                    _ => "audio",
                }
                .to_string();
                self.upsert_track(&track)?;
                changed += 1;
            }
        }
        Ok(changed)
    }
}

pub fn strip_file_scheme(uri_or_path: &str) -> String {
    let trimmed = uri_or_path.trim();
    if let Some(rest) = trimmed.strip_prefix("file://") {
        rest.to_string()
    } else {
        trimmed.to_string()
    }
}

fn remove_file_if_present(path_str: &str) {
    let clean = strip_file_scheme(path_str);
    if !clean.is_empty() {
        let _ = std::fs::remove_file(clean);
    }
}

fn row_to_stored_track(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredTrack> {
    let duration_ms: i64 = row.get(9)?;
    let audio_size: i64 = row.get(13)?;
    let video_size: i64 = row.get(14)?;
    let file_size: i64 = row.get(15)?;
    let sample_rate: i64 = row.get(18)?;
    Ok(StoredTrack {
        video_id: row.get(0)?,
        title: row.get(1)?,
        artist: row.get(2)?,
        album: row.get(3)?,
        thumbnail_url: row.get(4)?,
        artwork_local_path: row.get(5)?,
        audio_local_path: row.get(6)?,
        video_local_path: row.get(7)?,
        media_type: row.get(8)?,
        duration_ms: duration_ms.max(0) as u64,
        quality: row.get(10)?,
        bitrate_label: row.get(11)?,
        video_quality_label: row.get(12)?,
        audio_size_bytes: audio_size.max(0) as u64,
        video_size_bytes: video_size.max(0) as u64,
        file_size_bytes: file_size.max(0) as u64,
        downloaded_at_ms: row.get(16)?,
        codec: row.get(17)?,
        sample_rate: sample_rate.max(0) as u32,
        waveform_peaks: row.get(19)?,
        integrated_lufs: row.get(20)?,
        replay_gain_db: row.get(21)?,
        peak_linear: row.get(22)?,
    })
}
