import {
  BROWSER_USER_AGENT,
  decodeHtmlEntities,
  fetchWithTimeout,
  shortHash,
  stripHtmlTags,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';
import { downloadDirectMp3 } from './skysound';

const MUZOFOND_BASE = 'https://muzofond.fm';

export function parseMuzofondHtml(html: string, limit = 15): TrackCandidate[] {
  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();
  const chunks = html.split('<li class="item" data-id=').slice(1);

  for (const chunk of chunks) {
    if (tracks.length >= limit) break;
    const urlMatch = chunk.match(/data-url="(https?:\/\/[^"]+)"/i);
    const titleMatch = chunk.match(/<span class="track">([\s\S]*?)<\/span>/i);
    if (!urlMatch || !titleMatch) continue;

    const mp3Url = decodeHtmlEntities(urlMatch[1]).trim();
    if (!mp3Url || mp3Url.includes('/collections/')) continue;

    const id = shortHash(mp3Url);
    if (seen.has(id)) continue;
    seen.add(id);

    const artistMatch = chunk.match(/<span class="artist">([\s\S]*?)<\/span>/i);
    const durMatch = chunk.slice(0, 260).match(/data-duration="(\d+)"/i);
    const duration = durMatch ? Number.parseInt(durMatch[1], 10) || 0 : 0;

    tracks.push({
      cacheKey: `mf:${id}`,
      provider: 'muzofond',
      externalId: id,
      title: stripHtmlTags(titleMatch[1]) || 'Unknown Track',
      artist: artistMatch ? stripHtmlTags(artistMatch[1]) || 'Unknown Artist' : 'Unknown Artist',
      duration,
      quality: 'MP3 320k',
      coverUrl: null,
      sourceUrl: null,
      streamUrl: mp3Url,
      meta: { referer: `${MUZOFOND_BASE}/` },
    });
  }

  return tracks;
}

export async function searchMuzofond(query: string, limit = 15): Promise<TrackCandidate[]> {
  try {
    const res = await fetchWithTimeout(
      `${MUZOFOND_BASE}/search/${encodeURIComponent(query)}`,
      {
        headers: {
          'user-agent': BROWSER_USER_AGENT,
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8',
          referer: `${MUZOFOND_BASE}/`,
        },
      },
      4500
    );
    if (!res.ok) return [];
    const html = await res.text();
    return parseMuzofondHtml(html, limit);
  } catch {
    return [];
  }
}

export async function downloadMuzofondTrack(
  track: TrackCandidate
): Promise<DownloadedAudio | null> {
  return downloadDirectMp3(track, `${MUZOFOND_BASE}/`);
}
