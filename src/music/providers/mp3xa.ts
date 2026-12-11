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

const MP3XA_BASE = 'https://mp3xa.me';

export function parseMp3xaHtml(html: string, limit = 15): TrackCandidate[] {
  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();
  const chunks = html.split('class="plyr-item').slice(1);

  for (const chunk of chunks) {
    if (tracks.length >= limit) break;
    const urlMatch = chunk.match(/data-url="(https?:\/\/[^"]+\.mp3[^"]*)"/i);
    const titleMatch = chunk.match(/<div class="song_name">\s*<a[^>]*>([\s\S]*?)<\/a>/i);
    if (!urlMatch || !titleMatch) continue;

    const mp3Url = decodeHtmlEntities(urlMatch[1]).trim();
    const id = shortHash(mp3Url);
    if (seen.has(id)) continue;
    seen.add(id);

    const artistMatch = chunk.match(/<div class="name">\s*<a[^>]*>([\s\S]*?)<\/a>/i);
    const durMatch = chunk.match(/<span class="duration">(\d+):(\d+)<\/span>/i);
    const duration = durMatch
      ? Number.parseInt(durMatch[1], 10) * 60 + Number.parseInt(durMatch[2], 10)
      : 0;

    tracks.push({
      cacheKey: `mx:${id}`,
      provider: 'mp3xa',
      externalId: id,
      title: stripHtmlTags(titleMatch[1]) || 'Unknown Track',
      artist: artistMatch ? stripHtmlTags(artistMatch[1]) || 'Unknown Artist' : 'Unknown Artist',
      duration,
      quality: 'MP3 320k',
      coverUrl: null,
      sourceUrl: null,
      streamUrl: mp3Url,
      meta: { referer: `${MP3XA_BASE}/` },
    });
  }

  return tracks;
}

export async function searchMp3xa(query: string, limit = 15): Promise<TrackCandidate[]> {
  try {
    const res = await fetchWithTimeout(
      `${MP3XA_BASE}/search/?story=${encodeURIComponent(query)}`,
      {
        headers: {
          'user-agent': BROWSER_USER_AGENT,
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8',
          referer: `${MP3XA_BASE}/`,
        },
      },
      4500
    );
    if (!res.ok) return [];
    const html = await res.text();
    return parseMp3xaHtml(html, limit);
  } catch {
    return [];
  }
}

export async function downloadMp3xaTrack(track: TrackCandidate): Promise<DownloadedAudio | null> {
  return downloadDirectMp3(track, `${MP3XA_BASE}/`);
}
