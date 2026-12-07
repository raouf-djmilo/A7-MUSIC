export interface DetectedCollectionUrl {
  platform: 'spotify' | 'apple_music';
  collectionType: 'album' | 'playlist';
  id: string;
  country?: string;
  canonicalUrl: string;
}

/**
 * Detects whether a URL points to a full Spotify or Apple Music Album/Playlist.
 * Returns `null` for single tracks (e.g. Spotify `/track/`, Apple Music `?i=` or `/song/`)
 * so single songs continue going through the existing single-track extractors.
 */
export function detectCollectionUrl(inputUrl: string): DetectedCollectionUrl | null {
  const raw = (inputUrl || '').trim();
  if (!raw) return null;

  // Handle Spotify URI syntax: spotify:album:<id> or spotify:playlist:<id>
  const spotifyUriMatch = raw.match(/^spotify:(album|playlist):([A-Za-z0-9]{15,32})$/i);
  if (spotifyUriMatch) {
    const kind = spotifyUriMatch[1].toLowerCase() as 'album' | 'playlist';
    const id = spotifyUriMatch[2];
    return {
      platform: 'spotify',
      collectionType: kind,
      id,
      canonicalUrl: `https://open.spotify.com/${kind}/${id}`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const pathname = parsed.pathname || '';

  // 1) Spotify Albums & Playlists
  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    // Reject single track / artist / episode / show URLs explicitly
    if (/\/track\/[A-Za-z0-9]+/i.test(pathname)) return null;

    const albumMatch = pathname.match(
      /\/(?:intl-[a-z-]+\/)?(?:embed\/)?album\/([A-Za-z0-9]{15,32})/i
    );
    if (albumMatch?.[1]) {
      return {
        platform: 'spotify',
        collectionType: 'album',
        id: albumMatch[1],
        canonicalUrl: `https://open.spotify.com/album/${albumMatch[1]}`,
      };
    }

    const playlistMatch = pathname.match(
      /\/(?:intl-[a-z-]+\/)?(?:embed\/)?(?:user\/[^/]+\/)?playlist\/([A-Za-z0-9]{15,32})/i
    );
    if (playlistMatch?.[1]) {
      return {
        platform: 'spotify',
        collectionType: 'playlist',
        id: playlistMatch[1],
        canonicalUrl: `https://open.spotify.com/playlist/${playlistMatch[1]}`,
      };
    }
    return null;
  }

  // 2) Apple Music Albums & Playlists
  if (
    host === 'music.apple.com' ||
    host.endsWith('.music.apple.com') ||
    host === 'itunes.apple.com'
  ) {
    // Single song links inside an album include `?i=<trackId>` -> NOT a collection
    const trackParam = parsed.searchParams.get('i');
    if (trackParam && /^\d+$/.test(trackParam.trim())) {
      return null;
    }

    // Single song path `/song/...` -> NOT a collection
    if (/\/song\//i.test(pathname)) {
      return null;
    }

    // Extract optional 2-letter storefront country code
    const countryMatch = pathname.match(/^\/([a-z]{2})\//i);
    const country = (countryMatch?.[1] || 'us').toLowerCase();

    // Apple Music Playlist: /<country>/playlist/<slug>/pl.<id> or /playlist/pl.<id>
    const playlistMatch = pathname.match(/\/playlist\/(?:[^/]+\/)?(pl\.[A-Za-z0-9._-]+)/i);
    if (playlistMatch?.[1]) {
      const id = playlistMatch[1];
      return {
        platform: 'apple_music',
        collectionType: 'playlist',
        id,
        country,
        canonicalUrl: `https://music.apple.com/${country}/playlist/${id}`,
      };
    }

    // Apple Music Album: /<country>/album/<slug>/<numericId> or /album/<numericId>
    const albumMatch = pathname.match(/\/album\/(?:[^/]+\/)?(?:id)?(\d{5,})(?:\/|$)/i);
    if (albumMatch?.[1]) {
      const id = albumMatch[1];
      return {
        platform: 'apple_music',
        collectionType: 'album',
        id,
        country,
        canonicalUrl: `https://music.apple.com/${country}/album/${id}`,
      };
    }
  }

  return null;
}
