import { MAX_AUDIO_BYTES } from '../../config';
import {
  BROWSER_USER_AGENT,
  fetchWithTimeout,
  isValidMp3Bytes,
  type DownloadedAudio,
  type MusicSearchContext,
} from '../types';
import { downloadSoundCloudTrack, resolveSoundCloudUrl } from './soundcloud';

const GDSTUDIO_HOST = 'music.gdstudio.xyz';
const GDSTUDIO_VERSION = '2026.09.25';

function leftRotate32(x: number, amount: number): number {
  return ((x << amount) | (x >>> (32 - amount))) >>> 0;
}

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_TABLE = [
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcfea3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

/**
 * Custom MD5 variant used by music.gdstudio.xyz (intentionally uses 0xFCFEA3F8 at index 29).
 * Matches GDStudio's frontend signature algorithm bit-for-bit without external packages.
 */
export function gdStudioMd5(message: string): string {
  const input = new TextEncoder().encode(message);
  const bitLen = input.length * 8;
  const padLen = ((56 - ((input.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(input.length + 1 + padLen + 8);
  buf.set(input, 0);
  buf[input.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, bitLen >>> 0, true);
  view.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const words = new Uint32Array(16);
  for (let offset = 0; offset < buf.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      words[i] = view.getUint32(offset + i * 4, true);
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (c & ~d);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const tmp = (f + a + MD5_TABLE[i] + words[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + leftRotate32(tmp, MD5_SHIFTS[i])) >>> 0;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return Array.from(out)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}

export function makeGdStudioSign(
  payload: string,
  serverTime: string | number,
  host = GDSTUDIO_HOST,
  version = GDSTUDIO_VERSION
): string {
  const timePrefix = String(serverTime).slice(0, 9);
  const normVersion = version
    .split('.')
    .map((p) => (p.length === 1 ? `0${p}` : p))
    .join('');
  return gdStudioMd5(`${timePrefix}|${host}|${normVersion}|${payload}`).slice(-8).toUpperCase();
}

async function fetchValidMp3(
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = 6000
): Promise<Uint8Array | null> {
  const res = await fetchWithTimeout(
    url,
    { redirect: 'follow', headers, signal },
    timeoutMs
  );
  if (!res.ok) return null;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json')) return null;
  const len = Number.parseInt(res.headers.get('content-length') || '0', 10);
  if (len > MAX_AUDIO_BYTES) return null;

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength < 10_000 || bytes.byteLength > MAX_AUDIO_BYTES) return null;
  if (!isValidMp3Bytes(bytes)) return null;
  return bytes;
}

/**
 * Resolves a YouTube Music videoId via GDStudio (`music.gdstudio.xyz`) -> strict MP3 320k.
 */
export async function downloadViaGdStudio(
  videoId: string,
  bitrate = '320',
  signal?: AbortSignal
): Promise<{ audio: DownloadedAudio | null; reason?: string }> {
  try {
    const baseHeaders = {
      'user-agent': BROWSER_USER_AGENT,
      referer: `https://${GDSTUDIO_HOST}/`,
      origin: `https://${GDSTUDIO_HOST}`,
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/javascript, */*; q=0.01',
    };

    let serverTime = String(Math.floor(Date.now() / 1000));
    try {
      const tRes = await fetchWithTimeout(
        `https://${GDSTUDIO_HOST}/time`,
        { headers: baseHeaders, signal },
        2500
      );
      if (tRes.ok) {
        const txt = (await tRes.text()).trim();
        if (/^\d{9,12}$/.test(txt)) serverTime = txt;
      }
    } catch {
      // Use local unix timestamp fallback
    }

    const encodedId = encodeURIComponent(videoId)
      .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const sig = makeGdStudioSign(encodedId, serverTime);

    const apiUrl = `https://${GDSTUDIO_HOST}/api.php?types=url&id=${encodeURIComponent(
      videoId
    )}&source=ytmusic&br=${encodeURIComponent(bitrate)}&s=${sig}`;

    const res = await fetchWithTimeout(apiUrl, { headers: baseHeaders, signal }, 4500);
    if (!res.ok) return { audio: null, reason: `HTTP ${res.status}` };
    const json = (await res.json()) as { url?: string; br?: number };
    if (!json.url) return { audio: null, reason: 'no url' };

    const dlUrl = json.url.startsWith('http')
      ? json.url
      : new URL(json.url, `https://${GDSTUDIO_HOST}/`).toString();

    let bytes = await fetchValidMp3(dlUrl, { 'user-agent': BROWSER_USER_AGENT }, signal, 6000);
    if (!bytes) {
      bytes = await fetchValidMp3(
        `https://music-proxy.gdstudio.org/${dlUrl}`,
        { 'user-agent': BROWSER_USER_AGENT },
        signal,
        5500
      );
    }
    if (!bytes) return { audio: null, reason: 'non-mp3 or blocked stream' };

    return {
      audio: {
        data: bytes,
        mimeType: 'audio/mpeg',
        ext: 'mp3',
        quality: `MP3 ${json.br || bitrate}k`,
        size: bytes.byteLength,
      },
    };
  } catch (err) {
    return { audio: null, reason: err instanceof Error ? err.message.slice(0, 40) : 'err' };
  }
}

/**
 * Resolves a YouTube Music videoId to Spotify & SoundCloud links via free Odesli (`api.song.link`),
 * then downloads direct MP3 via MusicFab (Spotify CDN) or SoundCloud MP3.
 */
export async function downloadViaOdesliBridge(
  videoId: string,
  ctx?: MusicSearchContext,
  signal?: AbortSignal
): Promise<{ audio: DownloadedAudio | null; reason?: string }> {
  try {
    const odesliUrl = `https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(
      `https://music.youtube.com/watch?v=${videoId}`
    )}`;
    const res = await fetchWithTimeout(
      odesliUrl,
      { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' }, signal },
      3500
    );
    if (!res.ok) return { audio: null, reason: `odesli HTTP ${res.status}` };
    const json = (await res.json()) as {
      linksByPlatform?: {
        spotify?: { url?: string };
        soundcloud?: { url?: string };
      };
    };

    const spotifyUrl = json.linksByPlatform?.spotify?.url;
    const soundcloudUrl = json.linksByPlatform?.soundcloud?.url;
    if (!spotifyUrl && !soundcloudUrl) {
      return { audio: null, reason: 'no spotify/sc match' };
    }

    // 1. Try MusicFab Spotify -> direct MP3 CDN (1 POST + 1 GET)
    if (spotifyUrl) {
      try {
        const mfHeaders = {
          'user-agent': BROWSER_USER_AGENT,
          accept: '*/*',
          'content-type': 'application/json',
          origin: 'https://musicfab.io',
          referer: 'https://musicfab.io/',
        };
        const mfRes = await fetchWithTimeout(
          'https://musicfab.io/api/spotify',
          {
            method: 'POST',
            headers: mfHeaders,
            body: JSON.stringify({ url: spotifyUrl }),
            signal,
          },
          5500
        );
        if (mfRes.ok) {
          const mfJson = (await mfRes.json()) as {
            data?: { metadata?: { download?: string } };
          };
          const dlUrl = mfJson.data?.metadata?.download;
          if (dlUrl) {
            const bytes = await fetchValidMp3(dlUrl, mfHeaders, signal, 6000);
            if (bytes) {
              return {
                audio: {
                  data: bytes,
                  mimeType: 'audio/mpeg',
                  ext: 'mp3',
                  quality: 'MP3 320k',
                  size: bytes.byteLength,
                },
              };
            }
          }
        }
      } catch {
        // Fall through to SoundCloud bridge if available
      }
    }

    // 2. Try SoundCloud direct MP3 if Odesli found a SoundCloud release
    if (soundcloudUrl && ctx && !signal?.aborted) {
      const scTrack = await resolveSoundCloudUrl(soundcloudUrl, ctx);
      if (scTrack) {
        const audio = await downloadSoundCloudTrack(scTrack, ctx);
        if (audio && audio.ext === 'mp3') {
          return { audio };
        }
      }
    }

    return { audio: null, reason: 'bridge download failed' };
  } catch (err) {
    return { audio: null, reason: err instanceof Error ? err.message.slice(0, 40) : 'err' };
  }
}
