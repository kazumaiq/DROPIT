import { MAX_AUDIO_BYTES } from '../../config';
import {
  BROWSER_USER_AGENT,
  concatUint8Arrays,
  fetchWithTimeout,
  isValidAudioBytes,
  splitArtistAndTitle,
  type DownloadedAudio,
  type MusicSearchContext,
  type SoundCloudTranscoding,
  type TrackCandidate,
} from '../types';

const SC_CLIENT_ID_KV_KEY = 'sc:client_id';
const SC_CLIENT_ID_TTL_SEC = 60 * 60 * 12; // 12 hours
const MAX_HLS_SEGMENTS = 36; // Safe margin inside CF Workers subrequest limit
const SC_FALLBACK_CLIENT_IDS = [
  '9jZvetLfDs6An08euQgJ0lYlHkKdGFzV',
  'a3e059563d7fd3372b49b37f00a00bcf',
];

interface SoundCloudTrackRaw {
  id?: number;
  title?: string;
  duration?: number;
  full_duration?: number;
  artwork_url?: string | null;
  permalink_url?: string;
  downloadable?: boolean;
  has_downloads_left?: boolean;
  policy?: string;
  track_authorization?: string;
  user?: {
    username?: string;
    avatar_url?: string;
  };
  publisher_metadata?: {
    artist?: string;
  };
  media?: {
    transcodings?: SoundCloudTranscoding[];
  };
}

async function scanHtmlForClientId(pageUrl: string): Promise<string | null> {
  try {
    const homeRes = await fetchWithTimeout(
      pageUrl,
      {
        headers: {
          'user-agent': BROWSER_USER_AGENT,
          accept: 'text/html,application/xhtml+xml',
        },
      },
      4000
    );
    if (!homeRes.ok) return null;

    const html = await homeRes.text();

    // Sometimes mobile HTML embeds client_id directly
    const inlineMatch =
      html.match(/client_id\s*:\s*["']([0-9a-zA-Z]{32})["']/) ||
      html.match(/client_id=([0-9a-zA-Z]{32})/);
    if (inlineMatch?.[1]) return inlineMatch[1];

    const scriptUrls: string[] = [];
    const scriptRe = /<script[^>]+src="(https:\/\/[^"]*sndcdn\.com\/assets\/[^"]+\.js)"/gi;
    let match: RegExpExecArray | null;
    while ((match = scriptRe.exec(html)) !== null) {
      scriptUrls.push(match[1]);
    }

    // Fetch last 10 bundles in parallel (client_id lives near the end of SoundCloud's asset list)
    const targets = scriptUrls.reverse().slice(0, 10);
    const settled = await Promise.allSettled(
      targets.map(async (url) => {
        const jsRes = await fetchWithTimeout(
          url,
          { headers: { 'user-agent': BROWSER_USER_AGENT } },
          3500
        );
        if (!jsRes.ok) return null;
        const body = await jsRes.text();
        const idMatch =
          body.match(/client_id\s*:\s*["']([0-9a-zA-Z]{32})["']/) ||
          body.match(/client_id=([0-9a-zA-Z]{32})/);
        return idMatch?.[1] ?? null;
      })
    );

    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value) return r.value;
    }
  } catch {
    // Ignore and let caller try next page
  }
  return null;
}

/**
 * Extracts a live anonymous SoundCloud web `client_id` from SoundCloud desktop/mobile JS bundles.
 */
export async function discoverSoundCloudClientId(): Promise<string | null> {
  const fromDesktop = await scanHtmlForClientId('https://soundcloud.com/');
  if (fromDesktop) return fromDesktop;

  const fromMobile = await scanHtmlForClientId('https://m.soundcloud.com/');
  if (fromMobile) return fromMobile;

  return SC_FALLBACK_CLIENT_IDS[0];
}

export async function getSoundCloudClientId(
  ctx: MusicSearchContext,
  forceRefresh = false
): Promise<string | null> {
  if (!forceRefresh) {
    const cached = await ctx.getKv(SC_CLIENT_ID_KV_KEY);
    if (cached) return cached;
  }

  const fresh = await discoverSoundCloudClientId();
  if (fresh) {
    await ctx.setKv(SC_CLIENT_ID_KV_KEY, fresh, SC_CLIENT_ID_TTL_SEC);
  }
  return fresh;
}

function mapSoundCloudTrack(raw: SoundCloudTrackRaw): TrackCandidate | null {
  if (!raw?.id || !raw.title) return null;
  const transcodings = (raw.media?.transcodings ?? []).filter((t) => {
    const proto = (t.format?.protocol || '').toLowerCase();
    return Boolean(t.url) && !proto.startsWith('cbc-') && !proto.startsWith('ctr-');
  });

  if (transcodings.length === 0 && !(raw.downloadable && raw.has_downloads_left)) {
    return null;
  }

  const hasFullStream = transcodings.some((t) => !t.snipped);
  const isPreview = raw.policy === 'SNIP' || (!hasFullStream && transcodings.every((t) => t.snipped));

  const fallbackArtist =
    raw.publisher_metadata?.artist || raw.user?.username || 'SoundCloud Artist';
  const { artist, title } = splitArtistAndTitle(raw.title, fallbackArtist);

  const durationMs = raw.duration || raw.full_duration || 0;
  const duration = Math.round(durationMs / 1000);
  const rawArt = raw.artwork_url || raw.user?.avatar_url || null;
  const coverUrl = rawArt ? rawArt.replace('-large.', '-t300x300.') : null;

  const hasProgressiveMp3 = transcodings.some(
    (t) =>
      !t.snipped &&
      t.format?.protocol === 'progressive' &&
      (t.format?.mime_type || '').includes('mpeg')
  );

  return {
    cacheKey: `sc:${raw.id}`,
    provider: 'soundcloud',
    externalId: String(raw.id),
    title,
    artist,
    duration,
    quality: hasProgressiveMp3 ? 'MP3' : 'MP3 HQ',
    coverUrl,
    sourceUrl: raw.permalink_url ?? null,
    streamUrl: null,
    isPreview,
    meta: {
      scTranscodings: transcodings,
      scTrackAuth: raw.track_authorization,
      scDownloadable: Boolean(raw.downloadable && raw.has_downloads_left),
    },
  };
}

export async function searchSoundCloud(
  query: string,
  ctx: MusicSearchContext,
  limit = 12
): Promise<TrackCandidate[]> {
  let clientId = await getSoundCloudClientId(ctx);
  if (!clientId) return [];

  const doSearch = async (cid: string): Promise<Response> => {
    const params = new URLSearchParams({
      q: query,
      client_id: cid,
      limit: String(limit),
      offset: '0',
      linked_partitioning: '1',
      app_locale: 'en',
    });
    return fetchWithTimeout(
      `https://api-v2.soundcloud.com/search/tracks?${params.toString()}`,
      { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
      4500
    );
  };

  let res = await doSearch(clientId);
  if (res.status === 401 || res.status === 403) {
    await ctx.deleteKv(SC_CLIENT_ID_KV_KEY);
    clientId = await getSoundCloudClientId(ctx, true);
    if (!clientId) return [];
    res = await doSearch(clientId);
  }
  if (!res.ok) return [];

  const json = (await res.json()) as { collection?: SoundCloudTrackRaw[] };
  const tracks: TrackCandidate[] = [];
  for (const item of json.collection ?? []) {
    const mapped = mapSoundCloudTrack(item);
    if (mapped) tracks.push(mapped);
  }
  return tracks;
}

export async function resolveSoundCloudUrl(
  trackUrl: string,
  ctx: MusicSearchContext
): Promise<TrackCandidate | null> {
  let resolvedUrl = trackUrl.trim();
  // Expand on.soundcloud.com shortlinks
  if (/^https?:\/\/on\.soundcloud\.com\//i.test(resolvedUrl)) {
    try {
      const headRes = await fetchWithTimeout(
        resolvedUrl,
        { method: 'HEAD', redirect: 'follow', headers: { 'user-agent': BROWSER_USER_AGENT } },
        4000
      );
      if (headRes.url) resolvedUrl = headRes.url;
    } catch {
      // Keep original
    }
  }

  let clientId = await getSoundCloudClientId(ctx);
  if (!clientId) return null;

  const doResolve = async (cid: string): Promise<Response> => {
    const params = new URLSearchParams({ url: resolvedUrl, client_id: cid });
    return fetchWithTimeout(
      `https://api-v2.soundcloud.com/resolve?${params.toString()}`,
      { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
      4500
    );
  };

  let res = await doResolve(clientId);
  if (res.status === 401 || res.status === 403) {
    clientId = await getSoundCloudClientId(ctx, true);
    if (!clientId) return null;
    res = await doResolve(clientId);
  }
  if (!res.ok) return null;

  const data = (await res.json()) as SoundCloudTrackRaw & { kind?: string };
  if (data.kind !== 'track') return null;
  return mapSoundCloudTrack(data);
}

/**
 * Parses an HLS m3u8 playlist and concatenates raw MP3 segments into a single playable MP3 file.
 */
export async function downloadHlsMp3(playlistUrl: string): Promise<Uint8Array | null> {
  const m3uRes = await fetchWithTimeout(
    playlistUrl,
    { headers: { 'user-agent': BROWSER_USER_AGENT } },
    5000
  );
  if (!m3uRes.ok) return null;

  const text = await m3uRes.text();
  // Skip DRM-encrypted playlists
  if (text.includes('#EXT-X-KEY:') && !text.includes('METHOD=NONE')) {
    return null;
  }

  const base = new URL(playlistUrl);
  const segments: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    segments.push(line.startsWith('http') ? line : new URL(line, base).toString());
  }

  if (segments.length === 0 || segments.length > MAX_HLS_SEGMENTS) {
    return null;
  }

  const buffers: Uint8Array[] = new Array(segments.length);
  let totalBytes = 0;
  const BATCH_SIZE = 6;

  for (let i = 0; i < segments.length; i += BATCH_SIZE) {
    const batch = segments.slice(i, i + BATCH_SIZE);
    const downloaded = await Promise.all(
      batch.map(async (segUrl) => {
        const segRes = await fetchWithTimeout(
          segUrl,
          { headers: { 'user-agent': BROWSER_USER_AGENT } },
          6000
        );
        if (!segRes.ok) throw new Error(`HLS segment HTTP ${segRes.status}`);
        return new Uint8Array(await segRes.arrayBuffer());
      })
    );

    for (let j = 0; j < downloaded.length; j++) {
      buffers[i + j] = downloaded[j];
      totalBytes += downloaded[j].byteLength;
      if (totalBytes > MAX_AUDIO_BYTES) {
        return null;
      }
    }
  }

  return concatUint8Arrays(buffers);
}

export async function downloadSoundCloudTrack(
  track: TrackCandidate,
  ctx: MusicSearchContext
): Promise<DownloadedAudio | null> {
  const clientId = await getSoundCloudClientId(ctx);
  if (!clientId) return null;

  let transcodings = track.meta?.scTranscodings ?? [];
  let trackAuth = track.meta?.scTrackAuth;
  let downloadable = track.meta?.scDownloadable ?? false;

  if (transcodings.length === 0) {
    const hydrateRes = await fetchWithTimeout(
      `https://api-v2.soundcloud.com/tracks/${track.externalId}?client_id=${encodeURIComponent(clientId)}`,
      { headers: { 'user-agent': BROWSER_USER_AGENT } },
      4500
    );
    if (hydrateRes.ok) {
      const raw = (await hydrateRes.json()) as SoundCloudTrackRaw;
      transcodings = raw.media?.transcodings ?? [];
      trackAuth = raw.track_authorization;
      downloadable = Boolean(raw.downloadable && raw.has_downloads_left);
    }
  }

  // 1. Check original free download endpoint if enabled by artist
  if (downloadable) {
    try {
      const dlMetaRes = await fetchWithTimeout(
        `https://api-v2.soundcloud.com/tracks/${track.externalId}/download?client_id=${encodeURIComponent(clientId)}`,
        { headers: { 'user-agent': BROWSER_USER_AGENT } },
        4000
      );
      if (dlMetaRes.ok) {
        const dlMeta = (await dlMetaRes.json()) as { redirectUri?: string };
        if (dlMeta.redirectUri) {
          const audioRes = await fetchWithTimeout(
            dlMeta.redirectUri,
            { headers: { 'user-agent': BROWSER_USER_AGENT } },
            10000
          );
          const contentType = (audioRes.headers.get('content-type') || '').toLowerCase();
          const contentLen = Number.parseInt(audioRes.headers.get('content-length') || '0', 10);
          if (
            audioRes.ok &&
            contentLen <= MAX_AUDIO_BYTES &&
            (contentType.includes('mpeg') || contentType.includes('mp4') || contentType.includes('aac'))
          ) {
            const bytes = new Uint8Array(await audioRes.arrayBuffer());
            if (
              bytes.byteLength > 10_000 &&
              bytes.byteLength <= MAX_AUDIO_BYTES &&
              isValidAudioBytes(bytes)
            ) {
              const isMp4 = contentType.includes('mp4') || contentType.includes('aac');
              return {
                data: bytes,
                mimeType: isMp4 ? 'audio/mp4' : 'audio/mpeg',
                ext: isMp4 ? 'm4a' : 'mp3',
                quality: 'Original',
                size: bytes.byteLength,
              };
            }
          }
        }
      }
    } catch {
      // Fall through to transcodings
    }
  }

  // 2. Rank transcodings: prefer full progressive MP3 -> full HLS MP3 -> any progressive MP3
  const rankTranscoding = (t: SoundCloudTranscoding): number => {
    const proto = (t.format?.protocol || '').toLowerCase();
    const mime = (t.format?.mime_type || '').toLowerCase();
    const isMp3 = mime.includes('mpeg') || (t.preset || '').toLowerCase().includes('mp3');
    if (proto.startsWith('cbc-') || proto.startsWith('ctr-')) return -100;

    let score = 0;
    if (!t.snipped) score += 50;
    if (proto === 'progressive' && isMp3) score += 40;
    else if (proto === 'hls' && isMp3) score += 30;
    else if (proto === 'progressive') score += 15;
    else score -= 50; // Skip Opus/fMP4 HLS without ffmpeg
    return score;
  };

  const ordered = [...transcodings]
    .filter((t) => rankTranscoding(t) > 0)
    .sort((a, b) => rankTranscoding(b) - rankTranscoding(a));

  for (const transcoding of ordered) {
    try {
      const streamUrl = new URL(transcoding.url);
      streamUrl.searchParams.set('client_id', clientId);
      if (trackAuth) {
        streamUrl.searchParams.set('track_authorization', trackAuth);
      }

      const resolveRes = await fetchWithTimeout(
        streamUrl.toString(),
        { headers: { 'user-agent': BROWSER_USER_AGENT } },
        4500
      );
      if (!resolveRes.ok) continue;
      const resolved = (await resolveRes.json()) as { url?: string };
      if (!resolved.url) continue;

      const proto = (transcoding.format?.protocol || '').toLowerCase();
      if (proto === 'progressive') {
        const mp3Res = await fetchWithTimeout(
          resolved.url,
          { headers: { 'user-agent': BROWSER_USER_AGENT } },
          12000
        );
        if (!mp3Res.ok) continue;
        const len = Number.parseInt(mp3Res.headers.get('content-length') || '0', 10);
        if (len > MAX_AUDIO_BYTES) continue;

        const bytes = new Uint8Array(await mp3Res.arrayBuffer());
        if (
          bytes.byteLength < 10_000 ||
          bytes.byteLength > MAX_AUDIO_BYTES ||
          !isValidAudioBytes(bytes)
        ) {
          continue;
        }

        return {
          data: bytes,
          mimeType: 'audio/mpeg',
          ext: 'mp3',
          quality: transcoding.snipped ? 'Preview' : 'MP3',
          size: bytes.byteLength,
        };
      }

      if (proto === 'hls') {
        const bytes = await downloadHlsMp3(resolved.url);
        if (bytes && bytes.byteLength >= 10_000 && isValidAudioBytes(bytes)) {
          return {
            data: bytes,
            mimeType: 'audio/mpeg',
            ext: 'mp3',
            quality: transcoding.snipped ? 'Preview' : 'MP3',
            size: bytes.byteLength,
          };
        }
      }
    } catch {
      // Try next transcoding
    }
  }

  return null;
}
