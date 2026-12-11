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

const MORSMUSIC_MIRRORS = ['https://ruo.morsmusic.org', 'https://morsmusic.org'];

export function parseMorsMusicHtml(
  html: string,
  baseUrl = 'https://ruo.morsmusic.org',
  limit = 15
): TrackCandidate[] {
  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();
  const chunks = html.split(/class="[^"]*track\s+mustoggler/i).slice(1);

  for (const chunk of chunks) {
    if (tracks.length >= limit) break;

    const dlMatch =
      chunk.match(/class="[^"]*track-download[^"]*"[^>]*href="([^"]+)"/i) ||
      chunk.match(/href="([^"]+)"[^>]*class="[^"]*track-download[^"]*"/i);
    const titleMatch = chunk.match(
      /class="[^"]*media-name[^"]*"[^>]*>([\s\S]*?)<\/a>/i
    );
    const artistMatch = chunk.match(
      /class="[^"]*media-artist[^"]*"[^>]*>([\s\S]*?)<\/a>/i
    );

    if (!dlMatch || !titleMatch) continue;
    const rawUrl = decodeHtmlEntities(dlMatch[1]).trim();
    if (!rawUrl) continue;

    let mp3Url: string;
    try {
      mp3Url = new URL(rawUrl, baseUrl).toString();
    } catch {
      continue;
    }

    const id = shortHash(mp3Url);
    if (seen.has(id)) continue;
    seen.add(id);

    const durMatch = chunk.match(/class="[^"]*track-time[^"]*"[^>]*>\s*(\d{1,2}):(\d{2})/i);
    const duration = durMatch
      ? Number.parseInt(durMatch[1], 10) * 60 + Number.parseInt(durMatch[2], 10)
      : 0;

    tracks.push({
      cacheKey: `mm:${id}`,
      provider: 'morsmusic',
      externalId: id,
      title: stripHtmlTags(titleMatch[1]) || 'Unknown Track',
      artist: artistMatch ? stripHtmlTags(artistMatch[1]) || 'Unknown Artist' : 'Unknown Artist',
      duration,
      quality: 'MP3 320k',
      coverUrl: null,
      sourceUrl: null,
      streamUrl: mp3Url,
      meta: { referer: `${baseUrl}/` },
    });
  }

  return tracks;
}

export async function searchMorsMusic(query: string, limit = 15): Promise<TrackCandidate[]> {
  for (const base of MORSMUSIC_MIRRORS) {
    try {
      const res = await fetchWithTimeout(
        `${base}/search/${encodeURIComponent(query)}`,
        {
          headers: {
            'user-agent': BROWSER_USER_AGENT,
            accept: 'text/html,application/xhtml+xml',
            'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8',
            referer: `${base}/`,
          },
        },
        4500
      );
      if (!res.ok) continue;
      const html = await res.text();
      const tracks = parseMorsMusicHtml(html, base, limit);
      if (tracks.length > 0) return tracks;
    } catch {
      // Try next mirror
    }
  }
  return [];
}

export async function downloadMorsMusicTrack(
  track: TrackCandidate
): Promise<DownloadedAudio | null> {
  return downloadDirectMp3(track, 'https://ruo.morsmusic.org/');
}
