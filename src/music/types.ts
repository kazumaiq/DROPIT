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
    /** Cross-provider backups of the exact same track preserved across deduplication */
    mirrors?: TrackCandidate[];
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

/**
 * Tracks external `fetch()` calls per Worker invocation so we never hit
 * Cloudflare Workers Free Tier's 50-subrequest wall and always keep room
 * for Telegram `sendAudio` / `editMessageText` calls.
 */
export class SubrequestBudget {
  private used = 0;
  constructor(public readonly maxFetches = 38) {}

  get remaining(): number {
    return Math.max(0, this.maxFetches - this.used);
  }

  canSpend(count = 1): boolean {
    return this.used + count <= this.maxFetches;
  }

  spend(count = 1): boolean {
    if (!this.canSpend(count)) return false;
    this.used += count;
    return true;
  }
}

export interface MusicSearchContext {
  getKv: (key: string) => Promise<string | null>;
  setKv: (key: string, value: string, ttlSec: number) => Promise<void>;
  deleteKv: (key: string) => Promise<void>;
  quality: AudioQuality;
  customApiUrl?: string;
  budget?: SubrequestBudget;
}

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 5000
): Promise<Response> {
  const controller = new AbortController();
  const outer = init.signal;
  const onOuterAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) {
      controller.abort();
    } else {
      outer.addEventListener('abort', onOuterAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onOuterAbort);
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

/**
 * Validates actual audio magic bytes so HTML error pages / fake "fail" responses are rejected.
 * Recognizes MP3 (ID3 / MPEG frame sync), M4A/MP4 (ftyp), OGG (OggS), FLAC (fLaC), WAV (RIFF).
 */
export function isValidAudioBytes(b: Uint8Array): boolean {
  if (b.byteLength < 12) return false;
  // ID3 tag (MP3)
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true;
  // Raw MPEG audio frame sync (MP3 / ADTS AAC): 11 set bits (0xFF 0xE0)
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return true;
  // MP4 / M4A container (`....ftyp`)
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return true;
  // OggS
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return true;
  // fLaC
  if (b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) return true;
  // RIFF (WAV)
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) return true;
  // Some MP3s have leading zero padding before ID3 or sync frame
  const scanLimit = Math.min(b.byteLength - 4, 256);
  for (let i = 1; i < scanLimit; i++) {
    if (b[i] === 0x49 && b[i + 1] === 0x44 && b[i + 2] === 0x33) return true;
    if (b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0 && b[i + 1] !== 0xff) return true;
  }
  return false;
}

/**
 * Strictly validates MP3 audio bytes (ID3v2 tag or MPEG Layer I/II/III frame sync).
 * Rejects HTML/JSON error pages, M4A/MP4 containers, OGG/FLAC, and raw ADTS AAC.
 */
export function isValidMp3Bytes(b: Uint8Array): boolean {
  if (b.byteLength < 12) return false;
  // Explicitly reject MP4/M4A (`....ftyp`), OggS, fLaC, RIFF, HTML/JSON
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) return false;
  if (b[0] === 0x3c || b[0] === 0x7b) return false; // '<' HTML or '{' JSON

  // ID3v2 header
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true;

  // Check raw MPEG Audio frame sync (skipping optional leading 0x00 padding)
  const isMpegFrameSync = (b0: number, b1: number): boolean =>
    b0 === 0xff &&
    (b1 & 0xe0) === 0xe0 &&
    (b1 & 0x18) !== 0x08 && // MPEG version != reserved
    (b1 & 0x06) !== 0x00; // Layer != reserved (excludes ADTS AAC)

  if (isMpegFrameSync(b[0], b[1])) return true;

  const scanLimit = Math.min(b.byteLength - 4, 256);
  for (let i = 1; i < scanLimit; i++) {
    if (b[i] === 0x49 && b[i + 1] === 0x44 && b[i + 2] === 0x33) return true;
    if (isMpegFrameSync(b[i], b[i + 1])) return true;
    if (b[i] !== 0x00) break;
  }
  return false;
}

export function stripHtmlTags(raw: string): string {
  return decodeHtmlEntities(raw.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic 32-bit FNV-1a base36 hash for compact Telegram-safe cache keys.
 */
export function shortHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

