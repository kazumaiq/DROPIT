import { MAX_AUDIO_BYTES } from '../../config';
import {
  BROWSER_USER_AGENT,
  fetchWithTimeout,
  isValidAudioBytes,
  splitArtistAndTitle,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';

const AUDIUS_HOSTS = ['https://api.audius.co', 'https://discoveryprovider.audius.co'];
const AUDIUS_APP_NAME = 'DROPIT_MUSIC_BOT';

interface AudiusTrackRaw {
  id?: string;
  title?: string;
  duration?: number;
  permalink?: string;
  is_streamable?: boolean;
  artwork?: {
    '150x150'?: string;
    '480x480'?: string;
    '1000x1000'?: string;
  };
  user?: {
    name?: string;
    handle?: string;
  };
}

function mapAudiusTrack(raw: AudiusTrackRaw, host: string): TrackCandidate | null {
  if (!raw.id || !raw.title) return null;
  if (raw.is_streamable === false) return null;

  const fallbackArtist = raw.user?.name || raw.user?.handle || 'Audius Artist';
  const { artist, title } = splitArtistAndTitle(raw.title, fallbackArtist);

  return {
    cacheKey: `au:${raw.id}`,
    provider: 'audius',
    externalId: raw.id,
    title,
    artist,
    duration: Math.round(raw.duration || 0),
    quality: 'MP3 320k',
    coverUrl: raw.artwork?.['480x480'] ?? raw.artwork?.['150x150'] ?? null,
    sourceUrl: raw.permalink ? `https://audius.co${raw.permalink}` : null,
    streamUrl: `${host}/v1/tracks/${encodeURIComponent(raw.id)}/stream?app_name=${AUDIUS_APP_NAME}`,
  };
}

export async function searchAudius(query: string, limit = 10): Promise<TrackCandidate[]> {
  for (const host of AUDIUS_HOSTS) {
    try {
      const url = `${host}/v1/tracks/search?query=${encodeURIComponent(query)}&limit=${limit}&app_name=${AUDIUS_APP_NAME}`;
      const res = await fetchWithTimeout(
        url,
        { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
        4500
      );
      if (!res.ok) continue;

      const json = (await res.json()) as { data?: AudiusTrackRaw[] };
      const tracks: TrackCandidate[] = [];
      for (const item of json.data ?? []) {
        const mapped = mapAudiusTrack(item, host);
        if (mapped) tracks.push(mapped);
      }
      if (tracks.length > 0) return tracks;
    } catch {
      // Try fallback discovery node
    }
  }
  return [];
}

export async function fetchAudiusTrending(limit = 10): Promise<TrackCandidate[]> {
  for (const host of AUDIUS_HOSTS) {
    try {
      const url = `${host}/v1/tracks/trending?limit=${limit}&time=week&app_name=${AUDIUS_APP_NAME}`;
      const res = await fetchWithTimeout(
        url,
        { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
        4500
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { data?: AudiusTrackRaw[] };
      const tracks: TrackCandidate[] = [];
      for (const item of json.data ?? []) {
        const mapped = mapAudiusTrack(item, host);
        if (mapped) tracks.push(mapped);
      }
      if (tracks.length > 0) return tracks;
    } catch {
      // Try next host
    }
  }
  return [];
}

export async function downloadAudiusTrack(
  track: TrackCandidate
): Promise<DownloadedAudio | null> {
  const urls = [
    ...(track.streamUrl ? [track.streamUrl] : []),
    ...AUDIUS_HOSTS.map(
      (h) => `${h}/v1/tracks/${encodeURIComponent(track.externalId)}/stream?app_name=${AUDIUS_APP_NAME}`
    ),
  ];

  const uniqueUrls = [...new Set(urls)];
  for (const streamUrl of uniqueUrls) {
    try {
      const res = await fetchWithTimeout(
        streamUrl,
        { redirect: 'follow', headers: { 'user-agent': BROWSER_USER_AGENT } },
        12000
      );
      if (!res.ok) continue;

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html') || contentType.includes('application/json')) continue;

      const contentLen = Number.parseInt(res.headers.get('content-length') || '0', 10);
      if (contentLen > MAX_AUDIO_BYTES) continue;

      const data = new Uint8Array(await res.arrayBuffer());
      if (data.byteLength < 10_000 || data.byteLength > MAX_AUDIO_BYTES) continue;
      if (!isValidAudioBytes(data)) continue;

      return {
        data,
        mimeType: 'audio/mpeg',
        ext: 'mp3',
        quality: 'MP3 320k',
        size: data.byteLength,
      };
    } catch {
      // Try fallback node
    }
  }

  return null;
}
