import {
  BROWSER_USER_AGENT,
  decodeHtmlEntities,
  fetchWithTimeout,
  shortHash,
  splitArtistAndTitle,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';
import { downloadDirectMp3 } from './skysound';

const MUZMO_BASE = 'https://rmr.muzmo.cc';
const MUZMO_ROW_RE = /data-file="(\/[^"]+\.mp3[^"]*)"\s+data-title="([^"]*)"/gi;

export function parseMuzmoHtml(html: string, limit = 15): TrackCandidate[] {
  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;

  MUZMO_ROW_RE.lastIndex = 0;
  while ((match = MUZMO_ROW_RE.exec(html)) !== null && tracks.length < limit) {
    const path = decodeHtmlEntities(match[1]).trim();
    const rawTitle = decodeHtmlEntities(match[2]).trim();
    if (!path || !rawTitle) continue;

    const fullUrl = `${MUZMO_BASE}${path}`;
    const id = shortHash(fullUrl);
    if (seen.has(id)) continue;
    seen.add(id);

    const { artist, title } = splitArtistAndTitle(rawTitle, 'Unknown Artist');
    tracks.push({
      cacheKey: `mz:${id}`,
      provider: 'muzmo',
      externalId: id,
      title,
      artist,
      duration: 0,
      quality: 'MP3',
      coverUrl: null,
      sourceUrl: null,
      streamUrl: fullUrl,
      meta: { referer: `${MUZMO_BASE}/` },
    });
  }

  return tracks;
}

export async function searchMuzmo(query: string, limit = 15): Promise<TrackCandidate[]> {
  try {
    const res = await fetchWithTimeout(
      `${MUZMO_BASE}/search?q=${encodeURIComponent(query)}`,
      {
        headers: {
          'user-agent': BROWSER_USER_AGENT,
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8',
          referer: `${MUZMO_BASE}/`,
        },
      },
      4500
    );
    if (!res.ok) return [];
    const html = await res.text();
    return parseMuzmoHtml(html, limit);
  } catch {
    return [];
  }
}

export async function downloadMuzmoTrack(track: TrackCandidate): Promise<DownloadedAudio | null> {
  return downloadDirectMp3(track, `${MUZMO_BASE}/`);
}
