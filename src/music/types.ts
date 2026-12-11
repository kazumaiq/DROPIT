import type { AudioQuality, ProviderId } from '../types';

export interface SoundCloudTranscoding {
  url: string;
  preset?: string;
  snipped?: boolean;
  quality?: string;
  format?: {
    protocol?: string;
    mime_type?: string;
  };
}

export interface TrackCandidate {
  cacheKey: string;
  provider: ProviderId;
  externalId: string;
  title: string;
  artist: string;
  duration: number;
  quality: string;
  coverUrl: string | null;
  sourceUrl: string | null;
  streamUrl: string | null;
  isPreview?: boolean;
  /** Provider-specific metadata retained in search sessions to speed up downloads */
  meta?: {
    scTranscodings?: SoundCloudTranscoding[];
    scTrackAuth?: string;
    scDownloadable?: boolean;
    saavnUrls?: Array<{ quality: string; url: string }>;
    referer?: string;
  };
}

export interface DownloadedAudio {
  data: Uint8Array;
  mimeType: string;
  ext: 'mp3' | 'm4a';
  quality: string;
  size: number;
  thumbnail?: {
    data: Uint8Array;
    filename: string;
    mimeType: string;
  };
}

export interface ProviderHealthResult {
  provider: ProviderId;
  ok: boolean;
  latencyMs: number;
  count: number;
  error?: string;
}

export interface MusicSearchContext {
  getKv: (key: string) => Promise<string | null>;
  setKv: (key: string, value: string, ttlSec: number) => Promise<void>;
  deleteKv: (key: string) => Promise<void>;
  quality: AudioQuality;
  customApiUrl?: string;
}

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number.parseInt(num, 10)));
}

/**
 * Splits "Artist - Track Title" if uploader placed both inside title.
 */
export function splitArtistAndTitle(
  rawTitle: string,
  fallbackArtist: string
): { artist: string; title: string } {
  const cleanTitle = decodeHtmlEntities(rawTitle).replace(/\s+/g, ' ').trim();
  const cleanFallback = decodeHtmlEntities(fallbackArtist).replace(/\s+/g, ' ').trim() || 'Unknown';

  const sepMatch = cleanTitle.match(/^(.{2,48}?)\s+[-–—]\s+(.{2,})$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    // Avoid splitting if right side is only a remix/version tag like "(Slowed)"
    if (!/^\(.*\)$/.test(right) && !/^\[.*\]$/.test(right)) {
      return { artist: left, title: right };
    }
  }
  return { artist: cleanFallback, title: cleanTitle || 'Unknown Track' };
}

export function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    result.set(c, offset);
    offset += c.byteLength;
  }
  return result;
}
