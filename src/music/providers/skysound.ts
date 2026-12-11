import { MAX_AUDIO_BYTES } from '../../config';
import {
  BROWSER_USER_AGENT,
  decodeHtmlEntities,
  fetchWithTimeout,
  isValidAudioBytes,
  shortHash,
  splitArtistAndTitle,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';

const SKYSOUND_SEARCH_URL = 'https://skysound7.net/search?q=';
const SKY_ROW_RE = /data-url="([^"]+\.mp3[^"]*)"[\s\S]{0,1200}?title="Скачать\s+([^"]+)"/gi;

export function parseSkySoundHtml(html: string, limit = 15): TrackCandidate[] {
  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;

  SKY_ROW_RE.lastIndex = 0;
  while ((match = SKY_ROW_RE.exec(html)) !== null && tracks.length < limit) {
    const rawUrl = decodeHtmlEntities(match[1]).trim();
    const rawTitle = decodeHtmlEntities(match[2]).trim();
    if (!rawUrl || !rawTitle) continue;

    const fullUrl = rawUrl.startsWith('http')
      ? rawUrl
      : `https://skysound7.net${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
    const id = shortHash(fullUrl);
    if (seen.has(id)) continue;
    seen.add(id);

    const { artist, title } = splitArtistAndTitle(rawTitle, 'Unknown Artist');
    tracks.push({
      cacheKey: `sk:${id}`,
      provider: 'skysound',
      externalId: id,
      title,
      artist,
      duration: 0,
      quality: 'MP3 320k',
      coverUrl: null,
      sourceUrl: null,
      streamUrl: fullUrl,
      meta: { referer: 'https://skysound7.net/' },
    });
  }

  return tracks;
}

export async function searchSkySound(query: string, limit = 15): Promise<TrackCandidate[]> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(
        SKYSOUND_SEARCH_URL + encodeURIComponent(query),
        {
          headers: {
            'user-agent': BROWSER_USER_AGENT,
            accept: 'text/html,application/xhtml+xml',
            'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8',
          },
        },
        4500
      );
      if (res.status >= 500) {
        continue;
      }
      if (!res.ok) return [];
      const html = await res.text();
      return parseSkySoundHtml(html, limit);
    } catch {
      // Retry once on transient timeout/504
    }
  }
  return [];
}

export async function downloadDirectMp3(
  track: TrackCandidate,
  defaultReferer: string
): Promise<DownloadedAudio | null> {
  if (!track.streamUrl) return null;
  try {
    const res = await fetchWithTimeout(
      track.streamUrl,
      {
        redirect: 'follow',
        headers: {
          'user-agent': BROWSER_USER_AGENT,
          referer: track.meta?.referer || defaultReferer,
          accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.5',
        },
      },
      12000
    );
    if (!res.ok) return null;

    const contentLen = Number.parseInt(res.headers.get('content-length') || '0', 10);
    if (contentLen > MAX_AUDIO_BYTES) return null;

    const data = new Uint8Array(await res.arrayBuffer());
    if (data.byteLength < 10_000 || data.byteLength > MAX_AUDIO_BYTES) return null;
    if (!isValidAudioBytes(data)) return null;

    return {
      data,
      mimeType: 'audio/mpeg',
      ext: 'mp3',
      quality: track.quality || 'MP3',
      size: data.byteLength,
    };
  } catch {
    return null;
  }
}
