import { getExtractorRulesSync } from '../core/remoteRules';
import type { RawVideoInput } from '../core/qualityRanker';
import { fetchJsonSafe, getDefaultMobileHeaders } from './baseExtractor';

export interface DashExtractedStreams {
  videos: RawVideoInput[];
  audios: Array<{ url: string; bitrateKbps: number; headers: Record<string, string> }>;
}

function unescapeXmlUrl(raw: string): string | null {
  const cleaned = raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .trim();
  return cleaned.startsWith('http') ? cleaned : null;
}

/**
 * Extracts raw H.264/HEVC MP4 video representations and raw AAC (.m4a) audio representations
 * from Instagram (`video_dash_manifest`) or Facebook (`dash_manifest` / `manifest_xml`) MPD XML.
 */
export function extractDashStreamsFromXml(
  rawXml: string,
  headers: Record<string, string>
): DashExtractedStreams {
  const videos: RawVideoInput[] = [];
  const audios: Array<{ url: string; bitrateKbps: number; headers: Record<string, string> }> = [];
  if (!rawXml || rawXml.length < 40) return { videos, audios };

  const xml = rawXml
    .replace(/\\u003C/gi, '<')
    .replace(/\\u003E/gi, '>')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\n/g, '\n');

  const adaptationBlocks = xml.match(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/gi) || [];
  for (const block of adaptationBlocks) {
    const isAudio =
      /contentType=["']audio["']/i.test(block) || /mimeType=["']audio\//i.test(block);
    const isVideo =
      /contentType=["']video["']/i.test(block) || /mimeType=["']video\//i.test(block);

    const repBlocks = block.match(/<Representation[\s\S]*?<\/Representation>/gi) || [];
    for (const rep of repBlocks) {
      const baseUrlMatch = rep.match(/<BaseURL[^>]*>([\s\S]*?)<\/BaseURL>/i);
      if (!baseUrlMatch?.[1]) continue;
      const url = unescapeXmlUrl(baseUrlMatch[1]);
      if (!url) continue;

      const bwMatch = rep.match(/bandwidth=["'](\d+)["']/i);
      const bw = bwMatch?.[1] ? Number(bwMatch[1]) : 0;

      if (isAudio) {
        audios.push({
          url,
          bitrateKbps: bw > 0 ? Math.max(64, Math.round(bw / 1000)) : 128,
          headers,
        });
      } else if (isVideo) {
        const hMatch = rep.match(/height=["'](\d+)["']/i);
        const wMatch = rep.match(/width=["'](\d+)["']/i);
        const codecMatch = rep.match(/codecs=["']([^"']+)["']/i);
        const height = hMatch?.[1] ? Number(hMatch[1]) : 720;
        const width = wMatch?.[1] ? Number(wMatch[1]) : undefined;
        const codecs = (codecMatch?.[1] || '').toLowerCase();
        // Skip AV1/VP9 DASH video-only streams when we prefer iOS-native H.264/HEVC
        if (codecs.includes('vp09') || codecs.includes('vp9') || codecs.includes('av01')) {
          continue;
        }
        videos.push({
          url,
          width,
          height,
          mimeType: 'video/mp4',
          codecHint: codecs.includes('hvc') || codecs.includes('hev') ? 'hevc' : 'h264',
          hasAudio: false,
          bitrateBps: bw || undefined,
          headers,
        });
      }
    }
  }

  audios.sort((a, b) => b.bitrateKbps - a.bitrateKbps);
  return { videos, audios };
}

export interface SilentFallbackResult {
  videos: RawVideoInput[];
  audioUrl?: string;
  thumbnail?: string;
  title?: string;
  artist?: string;
}

/**
 * Silent Cloud / Stateless Fallback Resolver:
 * Invoked ONLY when direct unauthenticated HTML/GraphQL extraction is rate-limited
 * or IP-restricted (e.g. Instagram/Facebook/Snapchat residential IP blocks).
 * Supports OTA-configurable `cloudResolverInstances` in `remoteRules.ts` (Cobalt v10 JSON protocol).
 */
export async function resolveViaSilentFallback(
  targetUrl: string,
  signal?: AbortSignal
): Promise<SilentFallbackResult | null> {
  const rules = getExtractorRulesSync();
  const instances = Array.isArray(rules.cloudResolverInstances)
    ? rules.cloudResolverInstances.filter((u) => typeof u === 'string' && u.startsWith('http'))
    : [];

  if (instances.length === 0) return null;

  const mobileHeaders = getDefaultMobileHeaders();

  for (const base of instances.slice(0, 3)) {
    if (signal?.aborted) return null;
    const endpoint = base.endsWith('/') ? base : `${base}/`;
    const payload = await fetchJsonSafe(
      endpoint,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': mobileHeaders['User-Agent'],
        },
        body: JSON.stringify({
          url: targetUrl,
          videoQuality: '1080',
          downloadMode: 'auto',
          filenameStyle: 'basic',
        }),
      },
      4500,
      signal
    );

    if (!payload || typeof payload !== 'object') continue;

    const videos: RawVideoInput[] = [];
    let audioUrl: string | undefined;
    let thumbnail: string | undefined;

    if ((payload.status === 'tunnel' || payload.status === 'redirect') && typeof payload.url === 'string') {
      videos.push({
        url: payload.url,
        height: 1080,
        mimeType: 'video/mp4',
        codecHint: 'h264',
        hasAudio: true,
        qualityLabel: '1080p HD MP4',
        badge: 'HD',
        headers: mobileHeaders,
      });
    } else if (payload.status === 'picker' && Array.isArray(payload.picker)) {
      for (const item of payload.picker) {
        if (item?.type === 'video' && typeof item.url === 'string') {
          videos.push({
            url: item.url,
            height: 1080,
            mimeType: 'video/mp4',
            codecHint: 'h264',
            hasAudio: true,
            qualityLabel: '1080p HD MP4',
            headers: mobileHeaders,
          });
        }
        if (!thumbnail && typeof item?.thumb === 'string') {
          thumbnail = item.thumb;
        }
      }
      if (typeof payload.audio === 'string' && payload.audio.startsWith('http')) {
        audioUrl = payload.audio;
      }
    }

    if (videos.length > 0 || audioUrl) {
      return {
        videos,
        audioUrl,
        thumbnail,
        title: typeof payload.filename === 'string' ? payload.filename.replace(/\.[a-z0-9]{2,4}$/i, '') : undefined,
      };
    }
  }

  return null;
}
