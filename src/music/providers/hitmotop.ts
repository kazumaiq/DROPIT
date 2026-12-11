import { MAX_AUDIO_BYTES } from '../../config';
import {
  BROWSER_USER_AGENT,
  decodeHtmlEntities,
  fetchWithTimeout,
  isValidAudioBytes,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';

const HITMOTOP_HOSTS = ['https://rus.hitmotop.com', 'https://eu.hitmotop.com'];

interface HitmoMetaJson {
  id?: string | number;
  artist?: string;
  title?: string;
  url?: string;
  img?: string;
}

export function parseDurationString(raw: string): number {
  const parts = raw
    .trim()
    .split(':')
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => Number.isFinite(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

/**
 * Parses Hitmotop search HTML pages using `data-musmeta` JSON blocks plus fallback DOM regexes.
 */
export function parseHitmotopHtml(html: string, baseHost: string, limit = 12): TrackCandidate[] {
  const results: TrackCandidate[] = [];
  const seen = new Set<string>();

  // Match each track item block
  const itemRe = /<li[^>]*class="[^"]*tracks__item[^"]*"[^>]*data-musmeta=(?:'([^']+)'|"([^"]+)")[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRe.exec(html)) !== null && results.length < limit) {
    const rawJson = decodeHtmlEntities(match[1] || match[2] || '');
    const innerHtml = match[3] || '';
    try {
      const meta = JSON.parse(rawJson) as HitmoMetaJson;
      const mp3Url = (meta.url || '').trim();
      if (!mp3Url || !mp3Url.startsWith('http')) continue;

      const externalId = String(meta.id || mp3Url.split('/').pop() || results.length);
      if (seen.has(externalId)) continue;
      seen.add(externalId);

      const durMatch = innerHtml.match(/class="[^"]*track__fulltime[^"]*"[^>]*>([\d:]+)</i);
      const duration = durMatch ? parseDurationString(durMatch[1]) : 0;

      let coverUrl = meta.img && meta.img.startsWith('http') ? meta.img : null;
      if (!coverUrl && meta.img && meta.img.startsWith('/')) {
        coverUrl = `${baseHost}${meta.img}`;
      }
      if (coverUrl && coverUrl.includes('no-cover')) {
        coverUrl = null;
      }

      results.push({
        cacheKey: `hm:${externalId}`,
        provider: 'hitmotop',
        externalId,
        title: decodeHtmlEntities(meta.title || 'Unknown Track').trim(),
        artist: decodeHtmlEntities(meta.artist || 'Unknown Artist').trim(),
        duration,
        quality: 'MP3 320k',
        coverUrl,
        sourceUrl: `${baseHost}/song/${externalId}`,
        streamUrl: mp3Url,
        meta: { referer: `${baseHost}/` },
      });
    } catch {
      // Skip malformed item
    }
  }

  // Fallback parser if `data-musmeta` attribute order changed
  if (results.length === 0) {
    const fallbackRe = /data-musmeta=(?:'(\{[^']+\})'|"(\{[^"]+\})")/gi;
    while ((match = fallbackRe.exec(html)) !== null && results.length < limit) {
      const rawJson = decodeHtmlEntities(match[1] || match[2] || '');
      try {
        const meta = JSON.parse(rawJson) as HitmoMetaJson;
        if (!meta.url || !meta.url.startsWith('http')) continue;
        const externalId = String(meta.id || results.length);
        if (seen.has(externalId)) continue;
        seen.add(externalId);

        results.push({
          cacheKey: `hm:${externalId}`,
          provider: 'hitmotop',
          externalId,
          title: decodeHtmlEntities(meta.title || 'Unknown Track').trim(),
          artist: decodeHtmlEntities(meta.artist || 'Unknown Artist').trim(),
          duration: 0,
          quality: 'MP3',
          coverUrl: meta.img && meta.img.startsWith('http') && !meta.img.includes('no-cover') ? meta.img : null,
          sourceUrl: null,
          streamUrl: meta.url,
          meta: { referer: `${baseHost}/` },
        });
      } catch {
        // Ignore
      }
    }
  }

  return results;
}

export async function searchHitmotop(query: string, limit = 12): Promise<TrackCandidate[]> {
  for (const host of HITMOTOP_HOSTS) {
    try {
      const url = `${host}/search?q=${encodeURIComponent(query)}`;
      const res = await fetchWithTimeout(
        url,
        {
          headers: {
            'user-agent': BROWSER_USER_AGENT,
            accept: 'text/html,application/xhtml+xml',
            'accept-language': 'ru-RU,ru;q=0.9,en-US;q=0.8',
            referer: `${host}/`,
          },
        },
        4500
      );
      if (!res.ok) continue;
      const html = await res.text();
      const tracks = parseHitmotopHtml(html, host, limit);
      if (tracks.length > 0) return tracks;
    } catch {
      // Try mirror host
    }
  }
  return [];
}

export async function downloadHitmotopTrack(
  track: TrackCandidate
): Promise<DownloadedAudio | null> {
  if (!track.streamUrl) return null;
  const res = await fetchWithTimeout(
    track.streamUrl,
    {
      headers: {
        'user-agent': BROWSER_USER_AGENT,
        referer: track.meta?.referer || 'https://rus.hitmotop.com/',
        accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.5',
      },
    },
    12000
  );
  if (!res.ok) return null;

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) return null;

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
}
