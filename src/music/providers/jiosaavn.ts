import { MAX_AUDIO_BYTES } from '../../config';
import type { AudioQuality } from '../../types';
import {
  BROWSER_USER_AGENT,
  decodeHtmlEntities,
  fetchWithTimeout,
  isValidAudioBytes,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';

const SAAVN_API_BASES = ['https://saavn.sumit.co', 'https://saavn.dev'];

interface SaavnSongItem {
  id?: string;
  name?: string;
  duration?: number | string | null;
  url?: string;
  artists?: {
    primary?: Array<{ name?: string }>;
    featured?: Array<{ name?: string }>;
  };
  image?: Array<{ quality?: string; url?: string }>;
  downloadUrl?: Array<{ quality?: string; url?: string }>;
}

function pickDownloadVariant(
  urls: Array<{ quality: string; url: string }>,
  preferred: AudioQuality
): { quality: string; url: string } | null {
  if (urls.length === 0) return null;

  const byBitrate = [...urls].sort((a, b) => {
    const na = Number.parseInt(a.quality, 10) || 0;
    const nb = Number.parseInt(b.quality, 10) || 0;
    return nb - na;
  });

  if (preferred === 'sd') {
    const medium = byBitrate.find((u) => {
      const n = Number.parseInt(u.quality, 10) || 0;
      return n >= 96 && n <= 160;
    });
    return medium ?? byBitrate[byBitrate.length - 1];
  }

  return byBitrate[0];
}

export async function searchJioSaavn(
  query: string,
  preferredQuality: AudioQuality = 'auto',
  limit = 10
): Promise<TrackCandidate[]> {
  for (const base of SAAVN_API_BASES) {
    try {
      const url = `${base}/api/search/songs?query=${encodeURIComponent(query)}&page=0&limit=${limit}`;
      const res = await fetchWithTimeout(
        url,
        { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
        4500
      );
      if (!res.ok) continue;

      const json = (await res.json()) as {
        success?: boolean;
        data?: { results?: SaavnSongItem[] };
      };
      const items = json.data?.results ?? [];
      const tracks: TrackCandidate[] = [];

      for (const item of items) {
        if (!item.id || !item.name) continue;
        const variants = (item.downloadUrl ?? [])
          .filter((d): d is { quality: string; url: string } => Boolean(d.url && d.quality))
          .map((d) => ({ quality: d.quality, url: d.url }));
        const chosen = pickDownloadVariant(variants, preferredQuality);
        if (!chosen) continue;

        const artistsList = (item.artists?.primary ?? [])
          .map((a) => decodeHtmlEntities(a.name || '').trim())
          .filter(Boolean);
        const artist = artistsList.join(', ') || 'Unknown Artist';

        const images = item.image ?? [];
        const cover =
          images.find((i) => i.quality?.includes('500'))?.url ??
          images.find((i) => i.quality?.includes('150'))?.url ??
          images[images.length - 1]?.url ??
          null;

        const duration =
          typeof item.duration === 'number'
            ? item.duration
            : Number.parseInt(String(item.duration || '0'), 10) || 0;

        tracks.push({
          cacheKey: `js:${item.id}`,
          provider: 'jiosaavn',
          externalId: item.id,
          title: decodeHtmlEntities(item.name).trim(),
          artist,
          duration,
          quality: `M4A ${chosen.quality}`,
          coverUrl: cover,
          sourceUrl: item.url ?? null,
          streamUrl: chosen.url,
          meta: { saavnUrls: variants },
        });
      }

      if (tracks.length > 0) return tracks;
    } catch {
      // Try mirror
    }
  }
  return [];
}

export async function downloadJioSaavnTrack(
  track: TrackCandidate,
  preferredQuality: AudioQuality = 'auto'
): Promise<DownloadedAudio | null> {
  const candidates: Array<{ quality: string; url: string }> = [];
  if (track.meta?.saavnUrls && track.meta.saavnUrls.length > 0) {
    const first = pickDownloadVariant(track.meta.saavnUrls, preferredQuality);
    if (first) candidates.push(first);
    for (const v of track.meta.saavnUrls) {
      if (!candidates.some((c) => c.url === v.url)) candidates.push(v);
    }
  } else if (track.streamUrl) {
    candidates.push({ quality: track.quality || '320kbps', url: track.streamUrl });
  }

  for (const variant of candidates) {
    try {
      const res = await fetchWithTimeout(
        variant.url,
        { headers: { 'user-agent': BROWSER_USER_AGENT } },
        12000
      );
      if (!res.ok) continue;

      const contentLen = Number.parseInt(res.headers.get('content-length') || '0', 10);
      if (contentLen > MAX_AUDIO_BYTES) continue;

      const data = new Uint8Array(await res.arrayBuffer());
      if (data.byteLength < 10_000 || data.byteLength > MAX_AUDIO_BYTES) continue;
      if (!isValidAudioBytes(data)) continue;

      return {
        data,
        mimeType: 'audio/mp4',
        ext: 'm4a',
        quality: `M4A ${variant.quality}`,
        size: data.byteLength,
      };
    } catch {
      // Try lower bitrate variant
    }
  }

  return null;
}
