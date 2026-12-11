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

const DRIVEMUSIC_MIRRORS = ['https://drivemusic.me', 'https://rus.drivemusic.me'];

export function parseDriveMusicHtml(
  html: string,
  baseUrl = 'https://drivemusic.me',
  limit = 15
): TrackCandidate[] {
  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();
  const chunks = html.split(/class="[^"]*music-popular__item/i).slice(1);

  for (const chunk of chunks) {
    if (tracks.length >= limit) break;
    const urlMatch = chunk.match(/data-url="([^"]+)"/i);
    const titleMatch = chunk.match(
      /<a[^>]*class="[^"]*popular-play-author[^"]*"[^>]*>([\s\S]*?)<\/a>/i
    );
    const artistMatch = chunk.match(
      /class="[^"]*popular-play-composition[^"]*"[\s\S]{0,400}?<a[^>]*>([\s\S]*?)<\/a>/i
    );
    if (!urlMatch || !titleMatch) continue;

    const rawUrl = decodeHtmlEntities(urlMatch[1]).trim();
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

    const durMatch = chunk.match(/(\d{1,2}):(\d{2})/);
    const duration = durMatch
      ? Number.parseInt(durMatch[1], 10) * 60 + Number.parseInt(durMatch[2], 10)
      : 0;

    tracks.push({
      cacheKey: `dm:${id}`,
      provider: 'drivemusic',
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

export async function searchDriveMusic(query: string, limit = 15): Promise<TrackCandidate[]> {
  for (const base of DRIVEMUSIC_MIRRORS) {
    try {
      const searchUrl = `${base}/?do=search&subaction=search&story=${encodeURIComponent(query)}`;
      const res = await fetchWithTimeout(
        searchUrl,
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
      const tracks = parseDriveMusicHtml(html, base, limit);
      if (tracks.length > 0) return tracks;
    } catch {
      // Try next mirror
    }
  }
  return [];
}

export async function downloadDriveMusicTrack(
  track: TrackCandidate
): Promise<DownloadedAudio | null> {
  return downloadDirectMp3(track, 'https://drivemusic.me/');
}
