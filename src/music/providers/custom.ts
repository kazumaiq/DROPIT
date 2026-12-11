import { MAX_AUDIO_BYTES } from '../../config';
import {
  BROWSER_USER_AGENT,
  fetchWithTimeout,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';

interface CustomApiTrack {
  id?: string | number;
  title?: string;
  artist?: string;
  duration?: number;
  quality?: string;
  coverUrl?: string;
  cover_url?: string;
  downloadUrl?: string;
  download_url?: string;
  streamUrl?: string;
  url?: string;
}

/**
 * Optional external HTTP music backend configurable from the Admin Panel (`CUSTOM_AUDIO_API_URL`).
 * Expects GET <baseUrl>/search?q=<query> returning either an array or `{ results: [...] }`.
 */
export async function searchCustomApi(
  query: string,
  baseUrl: string,
  limit = 10
): Promise<TrackCandidate[]> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase || !/^https?:\/\//i.test(cleanBase)) return [];

  try {
    const endpoint = cleanBase.includes('{query}')
      ? cleanBase.replace('{query}', encodeURIComponent(query))
      : `${cleanBase}/search?q=${encodeURIComponent(query)}&limit=${limit}`;

    const res = await fetchWithTimeout(
      endpoint,
      { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
      5000
    );
    if (!res.ok) return [];

    const payload = (await res.json()) as CustomApiTrack[] | { results?: CustomApiTrack[]; data?: CustomApiTrack[] };
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.results)
        ? payload.results
        : Array.isArray(payload.data)
          ? payload.data
          : [];

    const tracks: TrackCandidate[] = [];
    for (let i = 0; i < list.length && tracks.length < limit; i++) {
      const item = list[i];
      const streamUrl = item.downloadUrl || item.download_url || item.streamUrl || item.url;
      if (!streamUrl || !item.title) continue;
      const extId = String(item.id ?? i);
      tracks.push({
        cacheKey: `cx:${extId}`,
        provider: 'custom',
        externalId: extId,
        title: item.title.trim(),
        artist: (item.artist || 'Unknown Artist').trim(),
        duration: Math.round(item.duration || 0),
        quality: item.quality || 'MP3',
        coverUrl: item.coverUrl || item.cover_url || null,
        sourceUrl: null,
        streamUrl,
      });
    }
    return tracks;
  } catch {
    return [];
  }
}

export async function downloadCustomTrack(
  track: TrackCandidate
): Promise<DownloadedAudio | null> {
  if (!track.streamUrl) return null;
  const res = await fetchWithTimeout(
    track.streamUrl,
    { redirect: 'follow', headers: { 'user-agent': BROWSER_USER_AGENT } },
    12000
  );
  if (!res.ok) return null;

  const contentLen = Number.parseInt(res.headers.get('content-length') || '0', 10);
  if (contentLen > MAX_AUDIO_BYTES) return null;

  const data = new Uint8Array(await res.arrayBuffer());
  if (data.byteLength < 10_000 || data.byteLength > MAX_AUDIO_BYTES) return null;

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const isMp4 = ct.includes('mp4') || ct.includes('m4a') || ct.includes('aac');
  return {
    data,
    mimeType: isMp4 ? 'audio/mp4' : 'audio/mpeg',
    ext: isMp4 ? 'm4a' : 'mp3',
    quality: track.quality || (isMp4 ? 'M4A' : 'MP3'),
    size: data.byteLength,
  };
}
