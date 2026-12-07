import {
  rankVideoVariantsForIOS,
  selectBestRawAudioVariant,
  type RawAudioInput,
  type RawVideoInput,
} from '../core/qualityRanker';
import { getExtractorRulesSync } from '../core/remoteRules';
import type {
  ExtractionContext,
  PlatformExtractor,
  ResolvedLinkMedia,
} from '../types/universalDownload.types';
import {
  decodeHtmlEntities,
  fetchJsonSafe,
  getDefaultMobileHeaders,
  safeShortHash,
} from './baseExtractor';

function extractTikTokVideoId(urlStr: string): string | null {
  const m = urlStr.match(/\/(?:video|photo|v)\/(\d{10,22})/);
  if (m?.[1]) return m[1];
  const itemId = urlStr.match(/[?&]item_id=(\d{10,22})/);
  return itemId?.[1] || null;
}

export const tiktokExtractor: PlatformExtractor = {
  id: 'tiktok',
  supportedPlatforms: ['tiktok'],

  canHandle(_url: string, hostname: string): boolean {
    const h = hostname.toLowerCase();
    return h === 'tiktok.com' || h.endsWith('.tiktok.com');
  },

  async extract(ctx: ExtractionContext): Promise<ResolvedLinkMedia> {
    const { normalized, signal, onStatus } = ctx;
    onStatus?.('جاري استخراج فيديو تيك توك بدون علامة مائية...', 'Extracting watermark-free TikTok video...');

    const rules = getExtractorRulesSync();
    const endpoints = rules.tikwmEndpoints || ['https://www.tikwm.com/api/'];
    const mobileHeaders = getDefaultMobileHeaders();

    // Launch TikWM HD extraction + official TikTok oEmbed in parallel
    const [tikwmData, oembed] = await Promise.all([
      (async () => {
        for (const ep of endpoints) {
          if (signal?.aborted) return null;
          const query = `${ep}?url=${encodeURIComponent(normalized.finalUrl)}&hd=1`;
          const json = await fetchJsonSafe(
            query,
            {
              headers: {
                Accept: 'application/json',
                'User-Agent': mobileHeaders['User-Agent'],
              },
            },
            7500,
            signal
          );
          if (json && json.code === 0 && json.data) {
            return json.data;
          }
        }
        return null;
      })(),
      fetchJsonSafe(
        `https://www.tiktok.com/oembed?url=${encodeURIComponent(normalized.finalUrl)}`,
        { headers: mobileHeaders },
        4500,
        signal
      ),
    ]);

    if (!tikwmData) {
      throw new Error('تعذر استخراج فيديو تيك توك. تأكد أن الفيديو عام وليس خاصاً.');
    }

    const rawId =
      String(tikwmData.id || extractTikTokVideoId(normalized.finalUrl) || safeShortHash(normalized.finalUrl));
    const title =
      decodeHtmlEntities(tikwmData.title || oembed?.title) ||
      `TikTok Video ${rawId.slice(-6)}`;
    const artist =
      decodeHtmlEntities(
        tikwmData.author?.nickname ||
          tikwmData.author?.unique_id ||
          oembed?.author_name
      ) || 'TikTok Creator';
    const thumbnail =
      tikwmData.origin_cover ||
      tikwmData.cover ||
      tikwmData.ai_dynamic_cover ||
      oembed?.thumbnail_url ||
      '';
    const durationMs = Math.max(1000, (Number(tikwmData.duration) || 15) * 1000);

    const videos: RawVideoInput[] = [];
    const resolveAssetUrl = (u?: string): string | null => {
      if (!u || typeof u !== 'string') return null;
      if (u.startsWith('http')) return u;
      if (u.startsWith('/')) return `https://www.tikwm.com${u}`;
      return null;
    };

    const hdPlay = resolveAssetUrl(tikwmData.hdplay);
    const stdPlay = resolveAssetUrl(tikwmData.play);
    const wmPlay = resolveAssetUrl(tikwmData.wmplay);

    if (hdPlay) {
      videos.push({
        url: hdPlay,
        height: 1080,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        fileSizeBytes: Number(tikwmData.hd_size) || undefined,
        hasAudio: true,
        needsMux: false,
        qualityLabel: '1080p HD (No Watermark)',
        badge: 'HD • بدون علامة',
        headers: mobileHeaders,
      });
    }

    if (stdPlay && stdPlay !== hdPlay) {
      videos.push({
        url: stdPlay,
        height: 720,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        fileSizeBytes: Number(tikwmData.size) || undefined,
        hasAudio: true,
        needsMux: false,
        qualityLabel: '720p Standard (No Watermark)',
        badge: hdPlay ? undefined : 'بدون علامة',
        headers: mobileHeaders,
      });
    }

    if (wmPlay && videos.length === 0) {
      videos.push({
        url: wmPlay,
        height: 540,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        fileSizeBytes: Number(tikwmData.wm_size) || undefined,
        hasAudio: true,
        needsMux: false,
        qualityLabel: '540p MP4',
        headers: mobileHeaders,
      });
    }

    const audios: RawAudioInput[] = [];
    const musicUrl = resolveAssetUrl(tikwmData.music || tikwmData.music_info?.play);
    if (musicUrl) {
      const lowerMusicUrl = musicUrl.toLowerCase();
      const isExplicitMp3 = lowerMusicUrl.includes('.mp3') && !lowerMusicUrl.includes('mp4');
      // Most TikTok original sounds are AAC (.m4a); exact extension is also locked from server Content-Type on download
      const guessedExt: 'm4a' | 'mp3' = isExplicitMp3 ? 'mp3' : 'm4a';
      const guessedMime = isExplicitMp3 ? 'audio/mpeg' : 'audio/mp4';
      audios.push({
        url: musicUrl,
        mimeType: guessedMime,
        ext: guessedExt,
        bitrateKbps: guessedExt === 'm4a' ? 192 : 128,
        hasVideo: false,
        label: 'Original Sound • Raw Audio',
        headers: mobileHeaders,
      });
    } else if (stdPlay || hdPlay) {
      // Fallback: extract original MP4 stream for audio playback
      audios.push({
        url: (stdPlay || hdPlay)!,
        mimeType: 'video/mp4',
        ext: 'mp4',
        bitrateKbps: 128,
        hasVideo: true,
        label: 'Original Video Audio',
        headers: mobileHeaders,
      });
    }

    const rankedVideos = rankVideoVariantsForIOS(videos);
    const bestAudio = selectBestRawAudioVariant(audios, {
      isStudioMaster: false,
      matchMethod: 'direct',
    });

    if (rankedVideos.length === 0 && !bestAudio) {
      throw new Error('لم يتم العثور على فيديو قابل للتحميل في رابط تيك توك.');
    }

    const contentKind = rankedVideos.length > 0 ? 'video_with_audio' : 'music_only';

    return {
      contentId: `tt_${rawId}`,
      platform: 'tiktok',
      sourceUrl: normalized.rawInput,
      canonicalUrl: normalized.finalUrl,
      contentKind,
      title,
      artist,
      album: tikwmData.music_info?.title ? decodeHtmlEntities(tikwmData.music_info.title) : undefined,
      thumbnail,
      durationMs,
      videoVariants: rankedVideos,
      bestAudio,
      qualitySummary:
        contentKind === 'video_with_audio'
          ? `${rankedVideos.map((v) => v.shortLabel).join(' • ')}${bestAudio ? ' + Raw Audio' : ''}`
          : bestAudio?.label || 'Raw Audio',
      resolvedAtMs: Date.now(),
    };
  },
};
