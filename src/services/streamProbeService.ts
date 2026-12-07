import type { Track } from '../store/useAudioStore';

export type AudioQualityOption = 'auto' | 'high' | 'medium';

export interface ResolvedStreamCandidate {
  url: string;
  kind: 'direct' | 'hls_m4a' | 'hls_mp3';
  ext: 'm4a' | 'mp3' | 'mp4';
  qualityLabel?: string;
  headers: Record<string, string>;
}

export interface StreamProbeResult {
  streamUrl: string;
  candidateUrls: string[];
  candidates: ResolvedStreamCandidate[];
  bitrateLabel: string;
}

export interface VideoProbeResult {
  streamUrl: string;
  candidateUrls: string[];
  candidates: ResolvedStreamCandidate[];
  videoQualityLabel: string;
}

const MIN_AUDIO_BYTES = 150 * 1024;
const MIN_VIDEO_BYTES = 250 * 1024;

const PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://api.piped.private.coffee',
  'https://piped-api.lunar.icu',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.leptons.xyz',
];

const INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
];

const IOS_CLIENT_VERSION = '20.03.2';
const IOS_CLIENT_USER_AGENT =
  'com.google.ios.youtube/20.03.2 (iPhone16,2; U; CPU iOS 18_2_0 like Mac OS X; en_US)';
const ANDROID_VR_USER_AGENT =
  'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
const ANDROID_CLIENT_VERSION = '20.10.38';
const ANDROID_CLIENT_USER_AGENT =
  'com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US) gzip';
const BROWSER_WATCH_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const MOBILE_SAFARI_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

export function isValidYouTubeId(id?: string | null): boolean {
  return Boolean(id && /^[a-zA-Z0-9_-]{11}$/.test(id.trim()));
}

let cachedScClientId: { clientId: string; fetchedAt: number } | null = null;
let cachedInnerTubeSession: { apiKey: string; visitorData: string; fetchedAt: number } | null = null;

async function fetchSoundCloudClientId(forceRefresh = false): Promise<string | null> {
  if (
    !forceRefresh &&
    cachedScClientId &&
    Date.now() - cachedScClientId.fetchedAt < 30 * 60 * 1000
  ) {
    return cachedScClientId.clientId;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5500);
  try {
    const homeRes = await fetch('https://soundcloud.com/', {
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_WATCH_USER_AGENT },
    });
    if (!homeRes.ok) return cachedScClientId?.clientId || null;
    const html = await homeRes.text();
    const scriptMatches = Array.from(
      html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)
    ).map((m) => m[1]);

    for (const scriptUrl of scriptMatches.slice(-4).reverse()) {
      const sController = new AbortController();
      const sTimeout = setTimeout(() => sController.abort(), 4500);
      try {
        const jsRes = await fetch(scriptUrl, {
          signal: sController.signal,
          headers: { 'User-Agent': BROWSER_WATCH_USER_AGENT },
        });
        if (!jsRes.ok) continue;
        const js = await jsRes.text();
        const match = js.match(/client_id\s*:\s*"([a-zA-Z0-9]{20,40})"/);
        if (match?.[1]) {
          cachedScClientId = { clientId: match[1], fetchedAt: Date.now() };
          return match[1];
        }
      } finally {
        clearTimeout(sTimeout);
      }
    }
    return cachedScClientId?.clientId || null;
  } catch {
    return cachedScClientId?.clientId || null;
  } finally {
    clearTimeout(timeout);
  }
}

function cleanTrackSearchText(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(
      /\(.*?official.*?\)|\[.*?official.*?\]|\(audio\)|\[audio\]|\(lyrics.*?\)|\[lyrics.*?\]|\(feat\..*?\)|\(ft\..*?\)/gi,
      ' '
    )
    .replace(/official music video|official video|official audio|hq audio|hd/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreSoundCloudMatch(
  sc: any,
  targetTitle: string,
  targetArtist: string,
  targetDurMs: number
): number {
  const dur = sc?.duration || 0;
  if (dur < 45000 || sc?.policy === 'SNIP' || sc?.policy === 'BLOCK') return -9999;
  const trs: any[] = sc?.media?.transcodings || [];
  if (trs.length === 0) return -9999;

  const hay = `${sc?.title || ''} ${sc?.user?.username || ''}`.toLowerCase();
  const orig = `${targetTitle} ${targetArtist}`.toLowerCase();
  let score = 0;

  const badKeywords = [
    'instrumental',
    'karaoke',
    'remix',
    'slowed',
    'reverb',
    'nightcore',
    '8d ',
    'type beat',
    'cover',
    'acapella',
    'speed up',
    'sped up',
  ];
  for (const kw of badKeywords) {
    if (hay.includes(kw) && !orig.includes(kw)) score -= 420;
  }
  if (hay.includes(' live') && !orig.includes('live')) score -= 90;

  const tokenize = (str: string) =>
    str
      .toLowerCase()
      .replace(/\(.*?\)|\[.*?\]/g, ' ')
      .replace(/[^a-z0-9\u0600-\u06FF\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2);

  const cleanTitle = cleanTrackSearchText(targetTitle).toLowerCase();
  if (cleanTitle.length >= 3 && hay.includes(cleanTitle)) {
    score += 140;
  }

  const titleWords = tokenize(targetTitle);
  const artistWords = tokenize(targetArtist);
  if (titleWords.length > 0) {
    const titleHits = titleWords.filter((w) => hay.includes(w)).length;
    score += Math.round((titleHits / titleWords.length) * 180);
  }
  if (artistWords.length > 0) {
    const artistHits = artistWords.filter((w) => hay.includes(w)).length;
    score += Math.round((artistHits / artistWords.length) * 120);
  }

  if (targetDurMs > 30000) {
    const diffRatio = Math.abs(dur - targetDurMs) / targetDurMs;
    if (diffRatio <= 0.08) score += 130;
    else if (diffRatio <= 0.2) score += 75;
    else if (diffRatio > 0.55) score -= 200;
  }

  if (trs.some((tr) => tr?.format?.protocol === 'progressive' && !tr?.snipped)) score += 65;
  else if (trs.some((tr) => `${tr?.format?.mime_type || ''}`.includes('mp4') && !tr?.snipped)) score += 50;

  return score;
}

async function extractSoundCloudAudioCandidates(track: Track): Promise<ResolvedStreamCandidate[]> {
  const clientId = await fetchSoundCloudClientId(false);
  if (!clientId) return [];

  const cleanTitle = cleanTrackSearchText(track.title);
  const cleanArtist = cleanTrackSearchText(track.artist);
  if (!cleanTitle) return [];

  const queries = Array.from(
    new Set([`${cleanArtist} ${cleanTitle}`.trim(), cleanTitle].filter((q) => q.length >= 2))
  );

  const collected: any[] = [];
  const seenScIds = new Set<number | string>();

  for (const q of queries) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(
        `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&client_id=${encodeURIComponent(clientId)}&limit=15`,
        { signal: controller.signal, headers: { 'User-Agent': BROWSER_WATCH_USER_AGENT } }
      );
      if (res.status === 401 || res.status === 403) {
        const refreshed = await fetchSoundCloudClientId(true);
        if (!refreshed) return [];
      }
      if (!res.ok) continue;
      const data = await res.json();
      for (const item of data?.collection || []) {
        if (item?.id && !seenScIds.has(item.id)) {
          seenScIds.add(item.id);
          collected.push(item);
        }
      }
      if (collected.length >= 10) break;
    } catch {
      // Try next query
    } finally {
      clearTimeout(timeout);
    }
  }

  const ranked = collected
    .map((sc) => ({ sc, score: scoreSoundCloudMatch(sc, cleanTitle, cleanArtist, track.duration || 0) }))
    .filter((entry) => entry.score > 140)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  const candidates: ResolvedStreamCandidate[] = [];
  const activeClientId = cachedScClientId?.clientId || clientId;

  for (const { sc } of ranked) {
    const trs: any[] = sc.media?.transcodings || [];
    const orderedTrs = [
      ...trs.filter((tr) => tr?.format?.protocol === 'progressive' && !tr?.snipped),
      ...trs.filter(
        (tr) =>
          tr?.format?.protocol === 'hls' &&
          `${tr?.format?.mime_type || ''}`.includes('mp4') &&
          !tr?.snipped
      ),
      ...trs.filter(
        (tr) =>
          tr?.format?.protocol === 'hls' &&
          `${tr?.format?.mime_type || ''}`.includes('mpeg') &&
          !tr?.snipped &&
          !`${tr?.preset || ''}`.includes('abr')
      ),
    ];

    for (const tr of orderedTrs) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      try {
        const authParam = sc.track_authorization
          ? `&track_authorization=${encodeURIComponent(sc.track_authorization)}`
          : '';
        const res = await fetch(
          `${tr.url}?client_id=${encodeURIComponent(activeClientId)}${authParam}`,
          { signal: controller.signal, headers: { 'User-Agent': BROWSER_WATCH_USER_AGENT } }
        );
        if (!res.ok) continue;
        const json = await res.json();
        if (typeof json?.url !== 'string' || !json.url.startsWith('http')) continue;

        if (tr.format?.protocol === 'progressive') {
          candidates.push({
            url: json.url,
            kind: 'direct',
            ext: 'mp3',
            headers: { 'User-Agent': BROWSER_WATCH_USER_AGENT },
          });
        } else if (`${tr.format?.mime_type || ''}`.includes('mp4')) {
          candidates.push({
            url: json.url,
            kind: 'hls_m4a',
            ext: 'm4a',
            headers: { 'User-Agent': BROWSER_WATCH_USER_AGENT },
          });
        } else {
          candidates.push({
            url: json.url,
            kind: 'hls_mp3',
            ext: 'mp3',
            headers: { 'User-Agent': BROWSER_WATCH_USER_AGENT },
          });
        }
      } catch {
        // Try next transcoding
      } finally {
        clearTimeout(timeout);
      }
    }
  }

  return candidates;
}

async function fetchInnerTubeSession(cleanId: string, forceRefresh = false) {
  if (
    !forceRefresh &&
    cachedInnerTubeSession &&
    Date.now() - cachedInnerTubeSession.fetchedAt < 15 * 60 * 1000
  ) {
    return cachedInnerTubeSession;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${cleanId}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_WATCH_USER_AGENT,
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) return cachedInnerTubeSession;
    const html = await res.text();
    const apiKeyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
    const visitorMatch = html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/);
    if (apiKeyMatch?.[1]) {
      cachedInnerTubeSession = {
        apiKey: apiKeyMatch[1],
        visitorData: visitorMatch?.[1] || cachedInnerTubeSession?.visitorData || '',
        fetchedAt: Date.now(),
      };
      return cachedInnerTubeSession;
    }
    return cachedInnerTubeSession;
  } catch {
    return cachedInnerTubeSession;
  } finally {
    clearTimeout(timeout);
  }
}

function pickBestAudioUrls(
  streams: Array<{ url?: string; mimeType?: string; type?: string; format?: string; bitrate?: number | string }>
): string[] {
  const valid = streams.filter(
    (s) => typeof s?.url === 'string' && s.url.startsWith('http') && !s.url.includes('.m3u8')
  );
  const ranked = [...valid].sort((a, b) => {
    const aMime = `${a.mimeType || a.type || a.format || ''}`.toLowerCase();
    const bMime = `${b.mimeType || b.type || b.format || ''}`.toLowerCase();
    const aIsM4a = aMime.includes('mp4') || aMime.includes('m4a') ? 1 : 0;
    const bIsM4a = bMime.includes('mp4') || bMime.includes('m4a') ? 1 : 0;
    if (aIsM4a !== bIsM4a) return bIsM4a - aIsM4a;
    return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
  });
  return Array.from(new Set(ranked.map((s) => s.url!)));
}

function pickBestMuxedVideoFormats(
  streams: Array<{
    url?: string;
    mimeType?: string;
    type?: string;
    container?: string;
    qualityLabel?: string;
    quality?: string;
    height?: number;
    itag?: number;
    videoOnly?: boolean;
  }>
): Array<{ url: string; qualityLabel: string }> {
  const valid = streams.filter((s) => {
    if (typeof s?.url !== 'string' || !s.url.startsWith('http') || s.url.includes('.m3u8')) {
      return false;
    }
    if (s.videoOnly === true) return false;
    const mime = `${s.mimeType || s.type || s.container || ''}`.toLowerCase();
    return mime.includes('mp4') || mime.includes('video');
  });

  const ranked = [...valid].sort((a, b) => {
    const aHeight = Number(a.height) || parseInt(`${a.qualityLabel || a.quality || '0'}`, 10) || 0;
    const bHeight = Number(b.height) || parseInt(`${b.qualityLabel || b.quality || '0'}`, 10) || 0;
    const aIsMp4 = `${a.mimeType || a.type || a.container || ''}`.toLowerCase().includes('mp4') ? 1 : 0;
    const bIsMp4 = `${b.mimeType || b.type || b.container || ''}`.toLowerCase().includes('mp4') ? 1 : 0;
    if (aIsMp4 !== bIsMp4) return bIsMp4 - aIsMp4;
    if (bHeight !== aHeight) return bHeight - aHeight;
    return (Number(b.itag) || 0) - (Number(a.itag) || 0);
  });

  const seen = new Set<string>();
  const out: Array<{ url: string; qualityLabel: string }> = [];
  for (const s of ranked) {
    if (s.url && !seen.has(s.url)) {
      seen.add(s.url);
      out.push({
        url: s.url,
        qualityLabel: s.qualityLabel || (s.height ? `${s.height}p MP4` : 'HD MP4'),
      });
    }
  }
  return out;
}

async function queryInnerTubeMediaCandidates(
  cleanId: string,
  mediaKind: 'audio' | 'video'
): Promise<ResolvedStreamCandidate[]> {
  const queryWithSession = async (
    session: { apiKey: string; visitorData: string } | null
  ): Promise<ResolvedStreamCandidate[]> => {
    const clients =
      mediaKind === 'video'
        ? [
            {
              priority: 0,
              clientName: 'ANDROID_VR',
              clientVersion: '1.60.19',
              clientNameId: '28',
              deviceMake: 'Oculus',
              deviceModel: 'Quest 3',
              osName: 'Android',
              osVersion: '12L',
              androidSdkVersion: 32,
              hl: 'en',
              gl: 'US',
              ua: ANDROID_VR_USER_AGENT,
            },
            {
              priority: 1,
              clientName: 'ANDROID',
              clientVersion: ANDROID_CLIENT_VERSION,
              clientNameId: '3',
              androidSdkVersion: 34,
              hl: 'en',
              gl: 'US',
              ua: ANDROID_CLIENT_USER_AGENT,
            },
          ]
        : [
            {
              priority: 0,
              clientName: 'IOS',
              clientVersion: IOS_CLIENT_VERSION,
              clientNameId: '5',
              deviceMake: 'Apple',
              deviceModel: 'iPhone16,2',
              osName: 'iPhone',
              osVersion: '18.2.0.22C152',
              hl: 'en',
              gl: 'US',
              ua: IOS_CLIENT_USER_AGENT,
            },
            {
              priority: 1,
              clientName: 'ANDROID_VR',
              clientVersion: '1.60.19',
              clientNameId: '28',
              deviceMake: 'Oculus',
              deviceModel: 'Quest 3',
              osName: 'Android',
              osVersion: '12L',
              androidSdkVersion: 32,
              hl: 'en',
              gl: 'US',
              ua: ANDROID_VR_USER_AGENT,
            },
            {
              priority: 2,
              clientName: 'ANDROID',
              clientVersion: ANDROID_CLIENT_VERSION,
              clientNameId: '3',
              androidSdkVersion: 34,
              hl: 'en',
              gl: 'US',
              ua: ANDROID_CLIENT_USER_AGENT,
            },
          ];

    const playerEndpoint = session?.apiKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(session.apiKey)}&prettyPrint=false`
      : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';

    const settled = await Promise.allSettled(
      clients.map(async (c: any) => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
          const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'User-Agent': c.ua,
            'X-YouTube-Client-Name': c.clientNameId,
            'X-YouTube-Client-Version': c.clientVersion,
          };
          if (session?.visitorData) {
            headers['X-Goog-Visitor-Id'] = session.visitorData;
          }
          const res = await fetch(playerEndpoint, {
            method: 'POST',
            signal: controller.signal,
            headers,
            body: JSON.stringify({
              videoId: cleanId,
              context: {
                client: {
                  clientName: c.clientName,
                  clientVersion: c.clientVersion,
                  ...(c.deviceMake ? { deviceMake: c.deviceMake } : {}),
                  ...(c.deviceModel ? { deviceModel: c.deviceModel } : {}),
                  ...(c.osName ? { osName: c.osName } : {}),
                  ...(c.osVersion ? { osVersion: c.osVersion } : {}),
                  ...(c.androidSdkVersion ? { androidSdkVersion: c.androidSdkVersion } : {}),
                  ...(session?.visitorData ? { visitorData: session.visitorData } : {}),
                  hl: c.hl,
                  gl: c.gl,
                },
                ...(c.thirdPartyEmbedUrl
                  ? { thirdParty: { embedUrl: c.thirdPartyEmbedUrl } }
                  : {}),
              },
              contentCheckOk: true,
              racyCheckOk: true,
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = await res.json();
          const streamingData = json?.streamingData || {};

          if (mediaKind === 'video') {
            const muxed = pickBestMuxedVideoFormats(streamingData.formats || []);
            if (muxed.length === 0) throw new Error('No direct muxed video formats');
            return {
              priority: c.priority,
              candidates: muxed.map((item) => ({
                url: item.url,
                kind: 'direct' as const,
                ext: 'mp4' as const,
                qualityLabel: item.qualityLabel,
                headers: { 'User-Agent': c.ua },
              })),
            };
          }

          const adaptive = streamingData.adaptiveFormats || [];
          // Prefer AAC/MP4 audio for native iOS AVPlayer compatibility
          const audioFormats = adaptive.filter(
            (f: any) =>
              typeof f?.url === 'string' &&
              `${f?.mimeType || ''}`.startsWith('audio/') &&
              `${f?.mimeType || ''}`.toLowerCase().includes('mp4')
          );
          const allAudioFormats =
            audioFormats.length > 0
              ? audioFormats
              : adaptive.filter(
                  (f: any) => typeof f?.url === 'string' && `${f?.mimeType || ''}`.startsWith('audio/')
                );
          const urls = pickBestAudioUrls(allAudioFormats);
          if (urls.length === 0) throw new Error('No direct audio formats');
          // Native mobile InnerTube clients (IOS / ANDROID_VR / ANDROID) use exact client UA only
          return {
            priority: c.priority,
            candidates: urls.map((url) => ({
              url,
              kind: 'direct' as const,
              ext: 'm4a' as const,
              headers: { 'User-Agent': c.ua },
            })),
          };
        } finally {
          clearTimeout(timeout);
        }
      })
    );

    const groups: Array<{ priority: number; candidates: ResolvedStreamCandidate[] }> = [];
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value.candidates.length > 0) {
        groups.push(r.value);
      }
    }
    groups.sort((a, b) => a.priority - b.priority);
    return groups.flatMap((g) => g.candidates);
  };

  const directPass = await queryWithSession(null);
  if (directPass.length > 0) return directPass;

  const session = await fetchInnerTubeSession(cleanId, false);
  const firstPass = await queryWithSession(session);
  if (firstPass.length > 0) return firstPass;

  const refreshedSession = await fetchInnerTubeSession(cleanId, true);
  if (refreshedSession && refreshedSession !== session) {
    return queryWithSession(refreshedSession);
  }
  return [];
}

export async function extractPipedDirectAudioStream(videoId: string): Promise<string | null> {
  const cleanId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');
  const pipedTasks = PIPED_INSTANCES.map(async (instance) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`${instance}/streams/${cleanId}`, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': MOBILE_SAFARI_USER_AGENT,
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const urls = pickBestAudioUrls(data?.audioStreams || []);
      if (urls.length > 0) return urls[0];
      throw new Error('No audio streams');
    } finally {
      clearTimeout(timeout);
    }
  });

  const invidiousTasks = INVIDIOUS_INSTANCES.map(async (instance) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3200);
    try {
      const res = await fetch(`${instance}/api/v1/videos/${cleanId}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const audioFormats = (data?.adaptiveFormats || []).filter(
        (f: any) => typeof f?.type === 'string' && f.type.startsWith('audio/')
      );
      const urls = pickBestAudioUrls(audioFormats);
      if (urls.length > 0) return urls[0];
      throw new Error('No invidious audio streams');
    } finally {
      clearTimeout(timeout);
    }
  });

  try {
    return await Promise.any([...pipedTasks, ...invidiousTasks]);
  } catch {
    return null;
  }
}

async function extractPipedDirectVideoCandidates(videoId: string): Promise<ResolvedStreamCandidate[]> {
  const cleanId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');
  const pipedTasks = PIPED_INSTANCES.map(async (instance) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3200);
    try {
      const res = await fetch(`${instance}/streams/${cleanId}`, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': MOBILE_SAFARI_USER_AGENT,
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const muxed = pickBestMuxedVideoFormats(data?.videoStreams || []);
      if (muxed.length > 0) {
        return muxed.map((m) => ({
          url: m.url,
          kind: 'direct' as const,
          ext: 'mp4' as const,
          qualityLabel: m.qualityLabel,
          headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
        }));
      }
      throw new Error('No muxed video streams');
    } finally {
      clearTimeout(timeout);
    }
  });

  const invidiousTasks = INVIDIOUS_INSTANCES.map(async (instance) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3400);
    try {
      const res = await fetch(`${instance}/api/v1/videos/${cleanId}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const muxed = pickBestMuxedVideoFormats(data?.formatStreams || []);
      if (muxed.length > 0) {
        return muxed.map((m) => ({
          url: m.url,
          kind: 'direct' as const,
          ext: 'mp4' as const,
          qualityLabel: m.qualityLabel,
          headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
        }));
      }
      throw new Error('No invidious muxed video streams');
    } finally {
      clearTimeout(timeout);
    }
  });

  try {
    return await Promise.any([...pipedTasks, ...invidiousTasks]);
  } catch {
    return [];
  }
}

export async function extractMirrorMediaStream(
  cleanId: string,
  format: 'm4a' | '720' | '360' = 'm4a',
  onProgress?: (progressRatio: number, statusText: string) => void
): Promise<string> {
  const youtubeUrl = `https://www.youtube.com/watch?v=${cleanId}`;
  const endpoints = [
    `https://loader.to/ajax/download.php?format=${format}&url=${encodeURIComponent(youtubeUrl)}`,
    `https://en.loader.to/ajax/download.php?format=${format}&url=${encodeURIComponent(youtubeUrl)}`,
  ];

  let conversionData: any = null;
  for (const endpoint of endpoints) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(endpoint, { signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) {
        const data = await res.json();
        if (data.id || data.success) {
          conversionData = data;
          break;
        }
      }
    } catch {
      // Try next mirror
    }
  }

  if (!conversionData || (!conversionData.id && !conversionData.progress_url)) {
    throw new Error('تعذر استخراج الصوت من السيرفر. تأكد من الاتصال بالإنترنت وحاول مجدداً.');
  }

  const progressUrl =
    conversionData.progress_url ||
    `https://lto2.affadaffa.com/api/progress?id=${conversionData.id}`;

  for (let poll = 0; poll < 12; poll++) {
    await new Promise((resolve) => setTimeout(resolve, 1400));
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const pRes = await fetch(progressUrl, { signal: controller.signal });
      clearTimeout(timeout);
      if (pRes.ok) {
        const pData = await pRes.json();
        const progressNum = Number(pData.progress) || 0;
        const normalizedRatio = 0.08 + Math.min(progressNum / 1000, 1.0) * 0.25;
        onProgress?.(normalizedRatio, pData.text || 'جاري تجهيز الملف الصوتي...');
        if (typeof pData.download_url === 'string' && pData.download_url.startsWith('http')) {
          return pData.download_url;
        }
      }
    } catch {
      // Retry poll
    }
  }

  throw new Error('استغرق تجهيز المقطع وقتاً طويلاً. يرجى المحاولة مرة أخرى.');
}

async function preflightVerifiedCandidates(
  candidates: ResolvedStreamCandidate[],
  minBytes: number
): Promise<ResolvedStreamCandidate[]> {
  if (candidates.length === 0) return [];
  const checks = await Promise.allSettled(
    candidates.map(async (c) => {
      if (c.url.startsWith('file://') || c.kind === 'hls_m4a' || c.kind === 'hls_mp3') {
        return c;
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        // Single-stream GET preflight (NO Range header) matching FileSystem.createDownloadResumable 1-to-1!
        // Immediately drops any googlevideo.com URL that rejects full single-stream downloads with 403.
        const res = await fetch(c.url, {
          method: 'GET',
          signal: controller.signal,
          headers: c.headers || { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const cl = Number(res.headers.get('content-length') || 0);
        if (cl > 0 && cl < minBytes) {
          throw new Error(`Content too small (${cl})`);
        }
        return c;
      } finally {
        controller.abort();
        clearTimeout(timeout);
      }
    })
  );

  const valid: ResolvedStreamCandidate[] = [];
  for (const res of checks) {
    if (res.status === 'fulfilled') {
      valid.push(res.value);
    }
  }
  return valid;
}

export async function extractRealYouTubeAudioStream(
  videoId: string,
  _quality: AudioQualityOption = 'auto',
  onProgress?: (progressRatio: number, statusText: string) => void
): Promise<string> {
  const cleanId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');

  const innerTubeCandidates = await queryInnerTubeMediaCandidates(cleanId, 'audio');
  if (innerTubeCandidates.length > 0) {
    onProgress?.(0.32, 'تم العثور على البث الصوتي الأصلي');
    return innerTubeCandidates[0].url;
  }

  const mirrorStreamUrl = await extractPipedDirectAudioStream(cleanId);
  if (mirrorStreamUrl) {
    onProgress?.(0.32, 'تم تجهيز التدفق الصوتي النقي');
    return mirrorStreamUrl;
  }

  return extractMirrorMediaStream(cleanId, 'm4a', onProgress);
}

const RESOLVED_AUDIO_PROBE_TTL_MS = 45 * 60 * 1000;
const MAX_RESOLVED_AUDIO_CACHE = 80;

class StreamProbeService {
  private inFlightAudioProbes = new Map<string, Promise<StreamProbeResult>>();
  private inFlightVideoProbes = new Map<string, Promise<VideoProbeResult>>();
  private resolvedAudioCache = new Map<string, { result: StreamProbeResult; expiresAt: number }>();

  getCachedAudioProbe(videoId?: string | null): StreamProbeResult | null {
    const key = videoId?.trim();
    if (!key) return null;
    const hit = this.resolvedAudioCache.get(key);
    if (!hit) return null;
    if (Date.now() > hit.expiresAt) {
      this.resolvedAudioCache.delete(key);
      return null;
    }
    return hit.result;
  }

  private setCachedAudioProbe(key: string, result: StreamProbeResult): void {
    if (!key || !result?.streamUrl) return;
    if (this.resolvedAudioCache.size >= MAX_RESOLVED_AUDIO_CACHE) {
      const oldestKey = this.resolvedAudioCache.keys().next().value;
      if (oldestKey) this.resolvedAudioCache.delete(oldestKey);
    }
    this.resolvedAudioCache.set(key, {
      result,
      expiresAt: Date.now() + RESOLVED_AUDIO_PROBE_TTL_MS,
    });
  }

  async prewarmAudioProbe(track: Track): Promise<StreamProbeResult | null> {
    if (!track?.videoId || !isValidYouTubeId(track.videoId)) return null;
    const cached = this.getCachedAudioProbe(track.videoId);
    if (cached) return cached;
    try {
      return await this.probeAudioStream(track, 'auto');
    } catch {
      return null;
    }
  }

  async probeAudioStream(
    track: Track,
    _quality: AudioQualityOption = 'auto',
    onProgress?: (progressRatio: number, statusText: string) => void
  ): Promise<StreamProbeResult> {
    const key = track.videoId || track.audioUrl || 'unknown';
    const cached = this.getCachedAudioProbe(key);
    if (cached && !onProgress) {
      return cached;
    }

    const existing = this.inFlightAudioProbes.get(key);
    if (existing) return existing;

    const promise = this.executeAudioProbe(track, onProgress).then((res) => {
      this.setCachedAudioProbe(key, res);
      return res;
    });
    this.inFlightAudioProbes.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inFlightAudioProbes.delete(key);
    }
  }

  async probeVideoStream(
    track: Track,
    onProgress?: (progressRatio: number, statusText: string) => void
  ): Promise<VideoProbeResult> {
    const key = `video:${track.videoId || 'unknown'}`;
    const existing = this.inFlightVideoProbes.get(key);
    if (existing) return existing;

    const promise = this.executeVideoProbe(track, onProgress);
    this.inFlightVideoProbes.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inFlightVideoProbes.delete(key);
    }
  }

  private async executeAudioProbe(
    track: Track,
    onProgress?: (progressRatio: number, statusText: string) => void
  ): Promise<StreamProbeResult> {
    const candidates: ResolvedStreamCandidate[] = [];
    const seenUrls = new Set<string>();
    const addCandidate = (c: ResolvedStreamCandidate) => {
      if (!c.url || seenUrls.has(c.url)) return;
      seenUrls.add(c.url);
      candidates.push(c);
    };

    if (
      track.audioUrl &&
      (track.audioUrl.startsWith('http') || track.audioUrl.startsWith('file://')) &&
      !track.audioUrl.includes('soundhelix.com')
    ) {
      const explicitExt: 'm4a' | 'mp3' = track.audioUrl.toLowerCase().includes('.mp3') ? 'mp3' : 'm4a';
      addCandidate({
        url: track.audioUrl,
        kind: 'direct',
        ext: explicitExt,
        headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
      });
    }

    if (candidates.length === 0 && isValidYouTubeId(track.videoId)) {
      const cleanId = track.videoId.trim();
      onProgress?.(0.10, 'جاري فحص النسخة الصوتية الأصلية...');
      const ytAudioRaw = await queryInnerTubeMediaCandidates(cleanId, 'audio').catch(() => []);
      const ytAudioVerified = await preflightVerifiedCandidates(ytAudioRaw, MIN_AUDIO_BYTES);
      for (const c of ytAudioVerified) addCandidate(c);
    }

    if (candidates.length === 0 && isValidYouTubeId(track.videoId)) {
      const cleanId = track.videoId.trim();
      onProgress?.(0.16, 'جاري الاتصال بمصدر الصوت المباشر...');
      const pipedUrl = await extractPipedDirectAudioStream(cleanId).catch(() => null);
      if (pipedUrl) {
        const verified = await preflightVerifiedCandidates(
          [{ url: pipedUrl, kind: 'direct', ext: 'm4a', headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT } }],
          MIN_AUDIO_BYTES
        );
        for (const c of verified) addCandidate(c);
      }
    }

    if (candidates.length === 0 && isValidYouTubeId(track.videoId)) {
      const cleanId = track.videoId.trim();
      const mirrorUrl = await extractMirrorMediaStream(cleanId, 'm4a', onProgress).catch(() => '');
      if (mirrorUrl) {
        const verified = await preflightVerifiedCandidates(
          [{ url: mirrorUrl, kind: 'direct', ext: 'm4a', headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT } }],
          MIN_AUDIO_BYTES
        );
        for (const c of verified) addCandidate(c);
      }
    }

    if (candidates.length === 0 && isValidYouTubeId(track.videoId)) {
      const cleanId = track.videoId.trim();
      onProgress?.(0.22, 'جاري تجهيز البث الصوتي المباشر...');
      const ytMuxRaw = await queryInnerTubeMediaCandidates(cleanId, 'video').catch(() => []);
      const ytMuxVerified = await preflightVerifiedCandidates(ytMuxRaw, MIN_AUDIO_BYTES);
      for (const c of ytMuxVerified) {
        addCandidate({ ...c, ext: 'mp4', qualityLabel: 'AAC Audio Fallback' });
      }
    }

    if (candidates.length === 0) {
      onProgress?.(0.28, 'جاري البحث عن مصدر بديل مطابق...');
      const scCandidates = await extractSoundCloudAudioCandidates(track).catch(() => []);
      for (const c of scCandidates) addCandidate(c);
    }

    if (candidates.length === 0) {
      throw new Error('تعذر العثور على مصدر صوت متاح للتحميل حالياً.');
    }

    onProgress?.(0.32, 'تم تجهيز مصادر الصوت الأصلية');
    return {
      streamUrl: candidates[0].url,
      candidateUrls: candidates.map((c) => c.url),
      candidates,
      bitrateLabel: 'AAC Master',
    };
  }

  private async executeVideoProbe(
    track: Track,
    onProgress?: (progressRatio: number, statusText: string) => void
  ): Promise<VideoProbeResult> {
    const candidates: ResolvedStreamCandidate[] = [];
    const seenUrls = new Set<string>();
    const addCandidate = (c: ResolvedStreamCandidate) => {
      if (!c.url || seenUrls.has(c.url)) return;
      seenUrls.add(c.url);
      candidates.push(c);
    };

    const rawVid = track.videoId?.trim() || '';
    if (isValidYouTubeId(rawVid)) {
      onProgress?.(0.12, 'جاري استخراج الفيديو الأصلي...');
      const ytVideoRaw = await queryInnerTubeMediaCandidates(rawVid, 'video').catch(() => []);
      const ytVideoVerified = await preflightVerifiedCandidates(ytVideoRaw, MIN_VIDEO_BYTES);
      for (const c of ytVideoVerified) addCandidate(c);

      if (candidates.length === 0) {
        onProgress?.(0.2, 'جاري فحص خوادم الفيديو البديلة...');
        const mirrorVideoRaw = await extractPipedDirectVideoCandidates(rawVid).catch(() => []);
        const mirrorVideoVerified = await preflightVerifiedCandidates(mirrorVideoRaw, MIN_VIDEO_BYTES);
        for (const c of mirrorVideoVerified) addCandidate(c);
      }

      if (candidates.length === 0) {
        onProgress?.(0.26, 'جاري تجهيز ملف الفيديو MP4...');
        const mirrorMp4 = await extractMirrorMediaStream(rawVid, '360', onProgress).catch(() => '');
        if (mirrorMp4) {
          addCandidate({
            url: mirrorMp4,
            kind: 'direct',
            ext: 'mp4',
            qualityLabel: '360p MP4',
            headers: { 'User-Agent': MOBILE_SAFARI_USER_AGENT },
          });
        }
      }
    }

    if (candidates.length === 0) {
      throw new Error('تعذر العثور على مصدر فيديو متاح لهذا المقطع حالياً.');
    }

    onProgress?.(0.32, 'تم تجهيز مصادر الفيديو الأصلية');
    return {
      streamUrl: candidates[0].url,
      candidateUrls: candidates.map((c) => c.url),
      candidates,
      videoQualityLabel: candidates[0].qualityLabel || 'HD MP4',
    };
  }
}

export const streamProbeService = new StreamProbeService();
