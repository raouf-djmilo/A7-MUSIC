use crate::error::A7MediaError;
use crate::models::TrackTags;
use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Accessor, Tag};
use std::path::Path;

pub fn read_tags(path: &Path) -> Result<TrackTags, A7MediaError> {
    let tagged = Probe::open(path)
        .map_err(|e| A7MediaError::Metadata {
            message: format!("Failed to open file for tag reading: {e}"),
        })?
        .read()
        .map_err(|e| A7MediaError::Metadata {
            message: format!("Failed to parse tags: {e}"),
        })?;

    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    match tag {
        Some(t) => {
            let pic = t
                .pictures()
                .iter()
                .find(|p| p.pic_type() == PictureType::CoverFront)
                .or_else(|| t.pictures().first());

            Ok(TrackTags {
                title: t.title().map(|s| s.to_string()),
                artist: t.artist().map(|s| s.to_string()),
                album: t.album().map(|s| s.to_string()),
                has_cover_art: pic.is_some(),
                cover_mime: pic.and_then(|p| p.mime_type().map(|m| m.as_str().to_string())),
            })
        }
        None => Ok(TrackTags {
            title: None,
            artist: None,
            album: None,
            has_cover_art: false,
            cover_mime: None,
        }),
    }
}

pub fn embed_tags_and_cover(
    path: &Path,
    title: &str,
    artist: &str,
    album: Option<&str>,
    cover_bytes: Option<&[u8]>,
) -> Result<(), A7MediaError> {
    let mut tagged = Probe::open(path)
        .map_err(|e| A7MediaError::Metadata {
            message: format!("Failed to open file for tagging: {e}"),
        })?
        .read()
        .map_err(|e| A7MediaError::Metadata {
            message: format!("Failed to read file for tagging: {e}"),
        })?;

    let target_tag_type = tagged.primary_tag_type();
    if tagged.tag(target_tag_type).is_none() {
        tagged.insert_tag(Tag::new(target_tag_type));
    }

    if let Some(tag) = tagged.tag_mut(target_tag_type) {
        if !title.trim().is_empty() {
            tag.set_title(title.trim().to_string());
        }
        if !artist.trim().is_empty() {
            tag.set_artist(artist.trim().to_string());
        }
        if let Some(alb) = album {
            let cleaned = alb.trim();
            if !cleaned.is_empty() {
                tag.set_album(cleaned.to_string());
            }
        }
        if let Some(bytes) = cover_bytes {
            if bytes.len() >= 128 {
                let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                    MimeType::Png
                } else {
                    MimeType::Jpeg
                };
                let picture = Picture::new_unchecked(
                    PictureType::CoverFront,
                    Some(mime),
                    None,
                    bytes.to_vec(),
                );
                tag.remove_picture_type(PictureType::CoverFront);
                tag.push_picture(picture);
            }
        }
    }

    tagged
        .save_to_path(path, WriteOptions::default())
        .map_err(|e| A7MediaError::Metadata {
            message: format!("Failed saving tags to {}: {e}", path.display()),
        })?;

    Ok(())
}
