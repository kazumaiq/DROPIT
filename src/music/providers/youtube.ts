import { MAX_AUDIO_BYTES } from '../../config';
import type { AudioQuality } from '../../types';
import {
  BROWSER_USER_AGENT,
  fetchWithTimeout,
  isValidMp3Bytes,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';

const YT_API_BASE = 'https://youtubei.googleapis.com/youtubei/v1';
const YTM_SEARCH_URL = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
const YT_SEARCH_URL = `${YT_API_BASE}/search?prettyPrint=false`;

// Verified search params from lavalink-devs/youtube-source
const YTM_SONGS_PARAMS = 'Eg-KAQwIARAAGAAgACgAMABqChADEAQQCRAFEAo=';
const YT_VIDEOS_PARAMS = 'EgIQAfABAQ==';

// SaveTube AES-128-CBC key (standard public key used by savetube.vip / y2mate.net.co)
const SAVETUBE_KEY_HEX = 'C5D58EF67A7584E4A29F6C35BBC4EB12';
const SAVENOW_PUBLIC_KEY = 'dfcb6d76f2f6a9894gjkege8a4ab232222';

const YOUTUBE_URL_RE =
  /(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|embed\/)|youtu\.be\/|music\.youtube\.com\/watch\?[^\s]*v=)([a-zA-Z0-9_-]{11})/i;

export function extractYouTubeVideoId(input: string): string | null {
  const m = input.trim().match(YOUTUBE_URL_RE);
  return m ? m[1] : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseDurationText(raw?: string): number {
  if (!raw) return 0;
  const parts = raw
    .trim()
    .split(':')
    .map((n) => Number.parseInt(n, 10))
    .filter((n) => Number.isFinite(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function cleanYouTubeArtist(raw: string): string {
  return raw
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s*VEVO$/i, '')
    .replace(/\s*Official$/i, '')
    .trim();
}

function cleanYouTubeTitle(raw: string, artist: string): { artist: string; title: string } {
  const clean = raw
    .replace(
      /\s*\((?:official\s+)?(?:music\s+)?(?:video|audio|lyric(?:s)?(?:\s+video)?|visualizer|hd|4k)\)/gi,
      ''
    )
    .replace(
      /\s*\[(?:official\s+)?(?:music\s+)?(?:video|audio|lyric(?:s)?(?:\s+video)?|visualizer|hd|4k)\]/gi,
      ''
    )
    .trim();

  const sep = clean.match(/^(.{2,48}?)\s+[-–—]\s+(.{2,})$/);
  if (sep && !/^\(.*\)$/.test(sep[2].trim())) {
    return {
      artist: sep[1].trim(),
      title: sep[2].trim(),
    };
  }

  return {
    artist: cleanYouTubeArtist(artist) || 'Unknown Artist',
    title: clean || raw.trim(),
  };
}

/**
 * Parses YouTube Music InnerTube `WEB_REMIX` search response.
 */
export function parseYouTubeMusicSearch(json: unknown, limit = 10): TrackCandidate[] {
  const root = json as Record<string, any>;
  const tabs = root?.contents?.tabbedSearchResultsRenderer?.tabs;
  if (!Array.isArray(tabs) || tabs.length === 0) return [];

  const sections = tabs[0]?.tabRenderer?.content?.sectionListRenderer?.contents ?? [];
  if (!Array.isArray(sections)) return [];

  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();

  for (const section of sections) {
    const shelfItems = section?.musicShelfRenderer?.contents;
    if (!Array.isArray(shelfItems)) continue;

    for (const entry of shelfItems) {
      if (tracks.length >= limit) break;
      const renderer = entry?.musicResponsiveListItemRenderer;
      const cols = renderer?.flexColumns;
      if (!Array.isArray(cols) || cols.length < 2) continue;

      const titleRun = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0];
      const title = String(titleRun?.text || '').trim();
      const videoId: string | undefined =
        titleRun?.navigationEndpoint?.watchEndpoint?.videoId ??
        renderer?.playlistItemData?.videoId;

      if (!videoId || !title || seen.has(videoId)) continue;
      seen.add(videoId);

      const metaRuns = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
      let artist = 'Unknown Artist';
      let duration = 0;

      if (Array.isArray(metaRuns) && metaRuns.length > 0) {
        const artistCandidates: string[] = [];
        for (const r of metaRuns) {
          const txt = String(r?.text || '').trim();
          if (!txt || txt === '•' || txt === '·' || txt === '&' || txt === ',') continue;
          if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(txt)) {
            duration = parseDurationText(txt);
            continue;
          }
          if (
            /^(?:song|video|песня|видео|трек|сингл|single|album)$/i.test(txt) ||
            /\b(?:plays|views|просмотр|прослуш)/i.test(txt)
          ) {
            continue;
          }
          if (
            artistCandidates.length === 0 ||
            r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
              ?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_ARTIST'
          ) {
            artistCandidates.push(txt);
          }
        }
        if (artistCandidates.length > 0) {
          artist = artistCandidates.slice(0, 2).join(', ');
        }
      }

      const thumbs = renderer?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
      const rawThumb =
        Array.isArray(thumbs) && thumbs.length > 0
          ? String(thumbs[thumbs.length - 1]?.url || '')
          : '';
      const coverUrl = rawThumb
        ? rawThumb.replace(/=w\d+-h\d+[^&]*/i, '=w500-h500-l90-rj')
        : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

      tracks.push({
        cacheKey: `yt:${videoId}`,
        provider: 'youtube',
        externalId: videoId,
        title,
        artist: cleanYouTubeArtist(artist),
        duration,
        quality: 'MP3 320k',
        coverUrl,
        sourceUrl: `https://music.youtube.com/watch?v=${videoId}`,
        streamUrl: null,
      });
    }
  }

  return tracks;
}

/**
 * Parses standard YouTube InnerTube `WEB` search response (catches newly uploaded <24h tracks & remixes).
 */
export function parseYouTubeWebSearch(json: unknown, limit = 8): TrackCandidate[] {
  const root = json as Record<string, any>;
  const sections =
    root?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
  if (!Array.isArray(sections)) return [];

  const tracks: TrackCandidate[] = [];
  const seen = new Set<string>();

  for (const section of sections) {
    const items = section?.itemSectionRenderer?.contents;
    if (!Array.isArray(items)) continue;

    for (const item of items) {
      if (tracks.length >= limit) break;
      const v = item?.videoRenderer;
      if (!v?.videoId) continue;

      const videoId = String(v.videoId);
      if (seen.has(videoId)) continue;

      const durText = v.lengthText?.simpleText ?? v.lengthText?.runs?.[0]?.text ?? '';
      const duration = parseDurationText(durText);
      // Skip livestreams (duration 0) or ultra-long mixes (>15 min)
      if (duration <= 0 || duration > 900) continue;

      const rawTitle = v.title?.runs?.[0]?.text ?? v.title?.simpleText ?? '';
      const rawAuthor = v.ownerText?.runs?.[0]?.text ?? v.longBylineText?.runs?.[0]?.text ?? 'YouTube';
      if (!rawTitle) continue;

      seen.add(videoId);
      const { artist, title } = cleanYouTubeTitle(String(rawTitle), String(rawAuthor));

      tracks.push({
        cacheKey: `yt:${videoId}`,
        provider: 'youtube',
        externalId: videoId,
        title,
        artist,
        duration,
        quality: 'MP3 320k',
        coverUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
        streamUrl: null,
      });
    }
  }

  return tracks;
}

async function searchYouTubeMusicApi(query: string, limit = 10): Promise<TrackCandidate[]> {
  try {
    const res = await fetchWithTimeout(
      YTM_SEARCH_URL,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': BROWSER_USER_AGENT,
          origin: 'https://music.youtube.com',
          referer: 'https://music.youtube.com/',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20240724.00.00',
              hl: 'en',
              gl: 'US',
            },
          },
          query,
          params: YTM_SONGS_PARAMS,
        }),
      },
      4500
    );
    if (!res.ok) return [];
    const data = await res.json();
    return parseYouTubeMusicSearch(data, limit);
  } catch {
    return [];
  }
}

async function searchYouTubeWebApi(query: string, limit = 8): Promise<TrackCandidate[]> {
  try {
    const res = await fetchWithTimeout(
      YT_SEARCH_URL,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': BROWSER_USER_AGENT,
          origin: 'https://www.youtube.com',
          referer: 'https://www.youtube.com/',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: '2.20260401.00.00',
              hl: 'en',
              gl: 'US',
            },
          },
          query,
          params: YT_VIDEOS_PARAMS,
        }),
      },
      4500
    );
    if (!res.ok) return [];
    const data = await res.json();
    return parseYouTubeWebSearch(data, limit);
  } catch {
    return [];
  }
}

/**
 * Searches BOTH YouTube Music Songs (official distributor releases <24h) and YouTube Videos in parallel.
 */
export async function searchYouTube(query: string, limit = 12): Promise<TrackCandidate[]> {
  const [ytm, ytw] = await Promise.all([
    searchYouTubeMusicApi(query, limit),
    searchYouTubeWebApi(query, Math.min(8, limit)),
  ]);

  const seen = new Set<string>();
  const merged: TrackCandidate[] = [];
  for (const item of [...ytm, ...ytw]) {
    if (seen.has(item.externalId)) continue;
    seen.add(item.externalId);
    merged.push(item);
    if (merged.length >= limit) break;
  }
  return merged;
}

/**
 * Resolves a direct YouTube / YouTube Music / youtu.be link via public oEmbed (zero bot checks on CF edge IPs).
 */
export async function resolveYouTubeUrl(url: string): Promise<TrackCandidate | null> {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) return null;

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const res = await fetchWithTimeout(
      oembedUrl,
      { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
      4000
    );
    if (res.ok) {
      const data = (await res.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      if (data.title) {
        const { artist, title } = cleanYouTubeTitle(data.title, data.author_name || 'YouTube');
        return {
          cacheKey: `yt:${videoId}`,
          provider: 'youtube',
          externalId: videoId,
          title,
          artist,
          duration: 0,
          quality: 'MP3 320k',
          coverUrl: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          sourceUrl: `https://music.youtube.com/watch?v=${videoId}`,
          streamUrl: null,
        };
      }
    }
  } catch {
    // Fall through to minimal candidate
  }

  return {
    cacheKey: `yt:${videoId}`,
    provider: 'youtube',
    externalId: videoId,
    title: `YouTube Track ${videoId}`,
    artist: 'YouTube',
    duration: 0,
    quality: 'MP3 320k',
    coverUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
    streamUrl: null,
  };
}

// ============================================================================
// Web Crypto AES-128-CBC helper for SaveTube (pure Web Standards — CF Workers)
// ============================================================================

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function decryptSaveTubePayload(
  encryptedBase64: string
): Promise<Record<string, any> | null> {
  try {
    const raw = base64ToBytes(encryptedBase64);
    if (raw.byteLength <= 16) return null;
    const iv = raw.slice(0, 16);
    const ciphertext = raw.slice(16);
    const keyBytes = hexToBytes(SAVETUBE_KEY_HEX);
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'AES-CBC' },
      false,
      ['decrypt']
    );
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, ciphertext);
    const jsonText = new TextDecoder().decode(plainBuf);
    return JSON.parse(jsonText) as Record<string, any>;
  } catch {
    return null;
  }
}

// ============================================================================
// Strict MP3 Byte Downloader & Racing Utility
// ============================================================================

async function fetchStrictMp3Bytes(
  url: string,
  extraHeaders: Record<string, string> = {},
  timeoutMs = 15000
): Promise<Uint8Array | null> {
  const res = await fetchWithTimeout(
    url,
    {
      redirect: 'follow',
      headers: {
        'user-agent': BROWSER_USER_AGENT,
        accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.5',
        ...extraHeaders,
      },
    },
    timeoutMs
  );
  if (!res.ok) return null;

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json')) return null;

  const contentLen = Number.parseInt(res.headers.get('content-length') || '0', 10);
  if (contentLen > MAX_AUDIO_BYTES) return null;

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength < 10_000 || bytes.byteLength > MAX_AUDIO_BYTES) return null;
  if (!isValidMp3Bytes(bytes)) return null;
  return bytes;
}

function makeMp3Result(bytes: Uint8Array, qualityLabel: string): DownloadedAudio {
  return {
    data: bytes,
    mimeType: 'audio/mpeg',
    ext: 'mp3',
    quality: qualityLabel,
    size: bytes.byteLength,
  };
}

async function raceConverters(
  tasks: Array<() => Promise<DownloadedAudio | null>>
): Promise<DownloadedAudio | null> {
  try {
    return await Promise.any(
      tasks.map(async (fn) => {
        const res = await fn();
        if (!res) throw new Error('empty');
        return res;
      })
    );
  } catch {
    return null;
  }
}

// ============================================================================
// 9 Independent Free YouTube -> Strict MP3 Converters (CF Workers Compatible)
// ============================================================================

/** 1. cnv.cx (Y2Meta-UK) — 2-step zero-key 320kbps MP3 */
async function convertViaCnvCx(videoId: string, bitrate: string): Promise<DownloadedAudio | null> {
  try {
    const baseHeaders = {
      origin: 'https://frame.y2meta-uk.com',
      referer: 'https://frame.y2meta-uk.com/',
      accept: '*/*',
      'user-agent': BROWSER_USER_AGENT,
    };
    const keyRes = await fetchWithTimeout(
      `https://cnv.cx/v2/sanity/key?id=${encodeURIComponent(videoId)}`,
      { headers: { ...baseHeaders, 'content-type': 'application/json' } },
      5000
    );
    if (!keyRes.ok) return null;
    const keyData = (await keyRes.json()) as { key?: string };
    if (!keyData.key) return null;

    const form = new URLSearchParams({
      link: `https://youtu.be/${videoId}`,
      format: 'mp3',
      audioBitrate: bitrate,
      videoQuality: '720',
      filenameStyle: 'pretty',
      vCodec: 'h264',
    }).toString();

    for (let attempt = 0; attempt < 3; attempt++) {
      const convRes = await fetchWithTimeout(
        'https://cnv.cx/v2/converter',
        {
          method: 'POST',
          headers: {
            ...baseHeaders,
            'content-type': 'application/x-www-form-urlencoded',
            key: keyData.key,
          },
          body: form,
        },
        10000
      );
      if (!convRes.ok) return null;
      const conv = (await convRes.json()) as { status?: string; url?: string; text?: string };

      if (
        (conv.status === 'tunnel' || conv.status === 'stream' || conv.status === 'redirect') &&
        conv.url
      ) {
        const dlUrl = conv.url.replace('/tunnel?', '/tunnel/?');
        const bytes = await fetchStrictMp3Bytes(dlUrl, {
          referer: 'https://frame.y2meta-uk.com/',
        });
        if (bytes) return makeMp3Result(bytes, `MP3 ${bitrate}k`);
        return null;
      }
      if (conv.status === 'processing' || conv.status === 'running' || conv.text === 'processing') {
        await sleep(1500);
        continue;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}

/** 2. cnvmp3.com — instant DB cache hit or server-side 320kbps MP3 convert */
async function convertViaCnvMp3(
  videoId: string,
  titleHint: string,
  preferredQuality: AudioQuality
): Promise<DownloadedAudio | null> {
  try {
    const qualityCode = preferredQuality === 'sd' ? 4 : 0; // 0=320k, 4=128k
    const bitrateLabel = preferredQuality === 'sd' ? '128k' : '320k';
    const headers = {
      'user-agent': BROWSER_USER_AGENT,
      'content-type': 'application/json',
      origin: 'https://cnvmp3.com',
      referer: 'https://cnvmp3.com/v55',
    };

    // Fast path: check cached MP3 in cnvmp3 database
    const checkRes = await fetchWithTimeout(
      'https://cnvmp3.com/check_database.php',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ youtube_id: videoId, quality: qualityCode, formatValue: 1 }),
      },
      5000
    );
    if (checkRes.ok) {
      const dbJson = (await checkRes.json()) as {
        success?: boolean;
        data?: { server_path?: string };
      };
      if (dbJson.success && dbJson.data?.server_path) {
        const cachedBytes = await fetchStrictMp3Bytes(dbJson.data.server_path, {
          referer: 'https://cnvmp3.com/',
        });
        if (cachedBytes) return makeMp3Result(cachedBytes, `MP3 ${bitrateLabel}`);
      }
    }

    // Slow path: trigger fresh MP3 conversion
    const convRes = await fetchWithTimeout(
      'https://cnvmp3.com/download_video_ucep.php',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          url: `https://www.youtube.com/watch?v=${videoId}`,
          quality: qualityCode,
          title: titleHint || videoId,
          formatValue: 1,
        }),
      },
      12000
    );
    if (!convRes.ok) return null;
    const conv = (await convRes.json()) as { success?: boolean; download_link?: string };
    if (!conv.success || !conv.download_link) return null;

    const bytes = await fetchStrictMp3Bytes(conv.download_link, {
      referer: 'https://cnvmp3.com/',
    });
    return bytes ? makeMp3Result(bytes, `MP3 ${bitrateLabel}`) : null;
  } catch {
    return null;
  }
}

/** 3. savetube.vip — AES-128-CBC encrypted CDN API -> direct MP3 */
async function convertViaSaveTube(videoId: string): Promise<DownloadedAudio | null> {
  try {
    const cdnRes = await fetchWithTimeout(
      'https://media.savetube.vip/api/random-cdn',
      { headers: { 'user-agent': BROWSER_USER_AGENT } },
      4500
    );
    if (!cdnRes.ok) return null;
    const cdnJson = (await cdnRes.json()) as { cdn?: string };
    if (!cdnJson.cdn) return null;

    const apiHeaders = {
      'user-agent': BROWSER_USER_AGENT,
      'content-type': 'application/json',
      origin: 'https://y2mate.net.co',
      referer: 'https://y2mate.net.co/',
    };

    const infoRes = await fetchWithTimeout(
      `https://${cdnJson.cdn}/v2/info`,
      {
        method: 'POST',
        headers: apiHeaders,
        body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}` }),
      },
      6000
    );
    if (!infoRes.ok) return null;
    const infoJson = (await infoRes.json()) as { status?: boolean; data?: string };
    if (!infoJson.status || typeof infoJson.data !== 'string') return null;

    const decrypted = await decryptSaveTubePayload(infoJson.data);
    if (!decrypted?.key) return null;

    const audioFormats = Array.isArray(decrypted.audio_formats) ? decrypted.audio_formats : [];
    const quality = String(audioFormats[0]?.quality || audioFormats[0]?.abr || '128');

    const dlRes = await fetchWithTimeout(
      `https://${cdnJson.cdn}/download`,
      {
        method: 'POST',
        headers: apiHeaders,
        body: JSON.stringify({
          id: videoId,
          downloadType: 'audio',
          quality,
          key: decrypted.key,
        }),
      },
      10000
    );
    if (!dlRes.ok) return null;
    const dlJson = (await dlRes.json()) as { status?: boolean; data?: { downloadUrl?: string } };
    const dlUrl = dlJson.data?.downloadUrl;
    if (!dlJson.status || !dlUrl) return null;

    const bytes = await fetchStrictMp3Bytes(dlUrl, { referer: 'https://y2mate.net.co/' });
    return bytes ? makeMp3Result(bytes, `MP3 ${quality}k`) : null;
  } catch {
    return null;
  }
}

/** 4. yt2song.com — streams 320kbps MP3 directly in POST response */
async function convertViaYt2Song(
  videoId: string,
  track: TrackCandidate,
  bitrate: string
): Promise<DownloadedAudio | null> {
  try {
    const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const headers = {
      'user-agent': BROWSER_USER_AGENT,
      accept: 'application/json',
      'content-type': 'application/json',
      origin: 'https://yt2song.com',
      referer: 'https://yt2song.com/',
    };

    const infoRes = await fetchWithTimeout(
      'https://yt2song.com/api/v1/infos',
      { method: 'POST', headers, body: JSON.stringify({ url: ytUrl }) },
      6000
    );
    if (!infoRes.ok) return null;
    const info = (await infoRes.json()) as Record<string, any>;
    const dur = Math.max(1, Number.parseInt(String(info.duration || track.duration || 180), 10) - 1);

    const dlRes = await fetchWithTimeout(
      'https://yt2song.com/api/v1/download',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          url: ytUrl,
          name: info.title || track.title || 'track',
          startTime: 0,
          endTime: dur,
          bitrate,
          format: 'mp3',
          artist: info.artist || track.artist || '',
          album: info.album || '',
          year: info.year || '',
          description: '',
          thumbnail: info.thumbnail || track.coverUrl || '',
        }),
      },
      16000
    );
    if (!dlRes.ok) return null;
    const ct = (dlRes.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/json')) return null;

    const bytes = new Uint8Array(await dlRes.arrayBuffer());
    if (bytes.byteLength < 10_000 || bytes.byteLength > MAX_AUDIO_BYTES) return null;
    if (!isValidMp3Bytes(bytes)) return null;
    return makeMp3Result(bytes, `MP3 ${bitrate}k`);
  } catch {
    return null;
  }
}

/** 5. hub.convert1s.com (MediaYTMP3) — 320kbps MP3 async job */
async function convertViaConvert1s(
  videoId: string,
  bitrate: string
): Promise<DownloadedAudio | null> {
  try {
    const baseHeaders = {
      'user-agent': BROWSER_USER_AGENT,
      accept: 'application/json',
      origin: 'https://media.ytmp3.gg',
      referer: 'https://media.ytmp3.gg/',
    };

    const initRes = await fetchWithTimeout(
      'https://hub.convert1s.com/api/download',
      {
        method: 'POST',
        headers: { ...baseHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          url: `https://www.youtube.com/watch?v=${videoId}`,
          os: 'windows',
          output: { type: 'audio', format: 'mp3' },
          audio: { bitrate: `${bitrate}k` },
        }),
      },
      7000
    );
    if (!initRes.ok) return null;
    const init = (await initRes.json()) as { statusUrl?: string; downloadUrl?: string };

    let dlUrl = init.downloadUrl || '';
    if (!dlUrl && init.statusUrl) {
      for (let i = 0; i < 5; i++) {
        await sleep(1200);
        const stRes = await fetchWithTimeout(init.statusUrl, { headers: baseHeaders }, 5000);
        if (!stRes.ok) return null;
        const st = (await stRes.json()) as { status?: string; downloadUrl?: string };
        if (st.status === 'completed' && st.downloadUrl) {
          dlUrl = st.downloadUrl;
          break;
        }
        if (st.status === 'failed' || st.status === 'error' || st.status === 'blocked') {
          return null;
        }
      }
    }
    if (!dlUrl) return null;

    const bytes = await fetchStrictMp3Bytes(dlUrl, { referer: 'https://media.ytmp3.gg/' });
    return bytes ? makeMp3Result(bytes, `MP3 ${bitrate}k`) : null;
  } catch {
    return null;
  }
}

/** 6. api.ezsrv.net (GMPion) — attest + 320kbps MP3 convert */
async function convertViaGmpion(
  videoId: string,
  bitrate: string
): Promise<DownloadedAudio | null> {
  try {
    const baseHeaders = {
      'user-agent': BROWSER_USER_AGENT,
      accept: '*/*',
      origin: 'https://gmpion.pl',
      referer: 'https://gmpion.pl/',
    };
    const jsonHeaders = { ...baseHeaders, 'content-type': 'application/json' };

    const attestRes = await fetchWithTimeout(
      'https://api.ezsrv.net/api/attest',
      { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ token: '' }) },
      5000
    );
    if (!attestRes.ok) return null;
    const attest = (await attestRes.json()) as { token?: string };

    const convRes = await fetchWithTimeout(
      'https://api.ezsrv.net/api/convert',
      {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          url: `https://www.youtube.com/watch?v=${videoId}`,
          format: 'mp3',
          quality: Number.parseInt(bitrate, 10) || 320,
          captchaToken: attest.token || '',
        }),
      },
      7000
    );
    if (!convRes.ok) return null;
    const conv = (await convRes.json()) as { jobId?: string; downloadUrl?: string };

    let dlUrl = conv.downloadUrl || '';
    if (!dlUrl && conv.jobId) {
      for (let i = 0; i < 5; i++) {
        await sleep(1400);
        const stRes = await fetchWithTimeout(
          `https://api.ezsrv.net/api/convert/status?jobId=${encodeURIComponent(conv.jobId)}`,
          { headers: baseHeaders },
          5000
        );
        if (!stRes.ok) return null;
        const st = (await stRes.json()) as { status?: string; downloadUrl?: string };
        if (st.status === 'done' && st.downloadUrl) {
          dlUrl = st.downloadUrl;
          break;
        }
        if (st.status === 'failed' || st.status === 'error' || st.status === 'blocked') {
          return null;
        }
      }
    }
    if (!dlUrl) return null;

    const bytes = await fetchStrictMp3Bytes(dlUrl, { referer: 'https://gmpion.pl/' });
    return bytes ? makeMp3Result(bytes, `MP3 ${bitrate}k`) : null;
  } catch {
    return null;
  }
}

/** 7. p.savenow.to (Y2Mate.yt / 4KDownload) — MP3 converter */
async function convertViaSaveNow(videoId: string): Promise<DownloadedAudio | null> {
  try {
    const headers = {
      'user-agent': BROWSER_USER_AGENT,
      origin: 'https://y2mate.yt',
      referer: 'https://y2mate.yt/en/',
    };
    const apiUrl = new URL('https://p.savenow.to/api/v2/download');
    apiUrl.searchParams.set('format', 'mp3');
    apiUrl.searchParams.set('url', `https://www.youtube.com/watch?v=${videoId}`);
    apiUrl.searchParams.set('apikey', SAVENOW_PUBLIC_KEY);

    const initRes = await fetchWithTimeout(apiUrl.toString(), { headers }, 7000);
    if (!initRes.ok) return null;
    const init = (await initRes.json()) as {
      success?: boolean;
      id?: string;
      progress_url?: string;
      download_url?: string;
    };

    let dlUrl = init.download_url || '';
    const pollUrl =
      init.progress_url ||
      (init.id ? `https://p.savenow.to/api/progress?id=${encodeURIComponent(init.id)}` : '');

    if (!dlUrl && pollUrl) {
      for (let i = 0; i < 5; i++) {
        await sleep(1500);
        const stRes = await fetchWithTimeout(pollUrl, { headers }, 5000);
        if (!stRes.ok) return null;
        const st = (await stRes.json()) as {
          success?: number | boolean;
          progress?: number;
          download_url?: string;
          error?: string;
        };
        if (st.download_url) {
          dlUrl = st.download_url;
          break;
        }
        if (st.success === false || st.error) return null;
      }
    }
    if (!dlUrl) return null;

    const bytes = await fetchStrictMp3Bytes(dlUrl);
    return bytes ? makeMp3Result(bytes, 'MP3') : null;
  } catch {
    return null;
  }
}

/** 8. api.ytmp3.tube (Y2Meta.nu) — widget token + 320kbps MP3 */
async function convertViaYtmp3Tube(
  videoId: string,
  bitrate: string
): Promise<DownloadedAudio | null> {
  try {
    const widgetUrl = `https://api.ytmp3.tube/widgetplus/1?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&title=Music`;
    const wRes = await fetchWithTimeout(
      widgetUrl,
      { headers: { 'user-agent': BROWSER_USER_AGENT, referer: 'https://y2meta.nu/' } },
      6000
    );
    if (!wRes.ok) return null;
    const html = await wRes.text();
    const m = html.match(/<script[^>]*id="widget-data"[^>]*>([\s\S]*?)<\/script>/i);
    if (!m) return null;
    const wd = JSON.parse(m[1]) as {
      videoId?: string;
      token?: string;
      timestamp?: string | number;
      encryptedVideoId?: string;
    };
    if (!wd.token || !wd.timestamp || !wd.encryptedVideoId) return null;

    const body = JSON.stringify({
      id: wd.videoId || videoId,
      audioBitrate: bitrate,
      token: wd.token,
      timestamp: wd.timestamp,
      secretToken: wd.encryptedVideoId,
    });
    const postHeaders = {
      'user-agent': BROWSER_USER_AGENT,
      'content-type': 'application/json',
      origin: 'https://api.ytmp3.tube',
      referer: 'https://api.ytmp3.tube/widgetplus/1',
    };

    for (let i = 0; i < 4; i++) {
      const cRes = await fetchWithTimeout(
        'https://api.ytmp3.tube/api/download/mp3',
        { method: 'POST', headers: postHeaders, body },
        8000
      );
      if (!cRes.ok) return null;
      const cJson = (await cRes.json()) as { status?: string; link?: string };
      if (cJson.status === 'fail') return null;
      if (cJson.status === 'ok' && cJson.link) {
        const bytes = await fetchStrictMp3Bytes(cJson.link, {
          referer: 'https://api.ytmp3.tube/',
        });
        return bytes ? makeMp3Result(bytes, `MP3 ${bitrate}k`) : null;
      }
      await sleep(1400);
    }
    return null;
  } catch {
    return null;
  }
}

/** 9. eta.etacloud.org (Y2Mate.gs) — auth -> init -> convert MP3 */
async function convertViaEtaCloud(videoId: string): Promise<DownloadedAudio | null> {
  try {
    const baseHeaders = {
      'user-agent': BROWSER_USER_AGENT,
      origin: 'https://y2mate.gs',
      referer: 'https://y2mate.gs/',
    };

    const authRes = await fetchWithTimeout(
      'https://eta.etacloud.org/api/v1/auth',
      { headers: baseHeaders },
      5000
    );
    if (!authRes.ok) return null;
    const auth = (await authRes.json()) as { key?: string; err?: number };
    if (!auth.key || (auth.err && auth.err !== 0)) return null;

    const initRes = await fetchWithTimeout(
      `https://eta.etacloud.org/api/v1/init?_=${Date.now()}`,
      { headers: { ...baseHeaders, authorization: `Bearer ${auth.key}` } },
      5000
    );
    if (!initRes.ok) return null;
    const init = (await initRes.json()) as { convertURL?: string };
    if (!init.convertURL) return null;

    let convUrl = `${init.convertURL}&v=${encodeURIComponent(videoId)}&f=mp3&_=${Date.now()}`;
    let conv: {
      error?: number;
      redirect?: number;
      redirectURL?: string;
      progressURL?: string;
      downloadURL?: string;
    } = {};

    for (let hop = 0; hop < 2; hop++) {
      const cRes = await fetchWithTimeout(convUrl, { headers: baseHeaders }, 8000);
      if (!cRes.ok) return null;
      conv = (await cRes.json()) as typeof conv;
      if (conv.error && conv.error !== 0) return null;
      if (conv.redirect === 1 && conv.redirectURL) {
        convUrl = `${conv.redirectURL}&v=${encodeURIComponent(videoId)}&f=mp3&_=${Date.now()}`;
        continue;
      }
      break;
    }

    if (!conv.downloadURL) return null;
    if (conv.progressURL) {
      let ready = false;
      for (let i = 0; i < 4; i++) {
        await sleep(1500);
        const pRes = await fetchWithTimeout(
          `${conv.progressURL}&_=${Date.now()}`,
          { headers: baseHeaders },
          5000
        );
        if (!pRes.ok) return null;
        const pJson = (await pRes.json()) as { progress?: number; error?: number };
        if (pJson.error && pJson.error !== 0) return null;
        if (pJson.progress === 3) {
          ready = true;
          break;
        }
      }
      if (!ready) return null;
    }

    const finalUrl = `${conv.downloadURL}&v=${encodeURIComponent(videoId)}&f=mp3&r=y2mate.gs`;
    const bytes = await fetchStrictMp3Bytes(finalUrl, baseHeaders);
    return bytes ? makeMp3Result(bytes, 'MP3') : null;
  } catch {
    return null;
  }
}

/**
 * Downloads ANY YouTube / YouTube Music track as STRICT MP3 (audio/mpeg) using a
 * 3-tier racing fleet of 9 independent zero-key YouTube-to-MP3 HTTP backends.
 * Works directly from Cloudflare Workers datacenter IPs without PO tokens or yt-dlp.
 */
export async function downloadYouTubeTrack(
  track: TrackCandidate,
  preferredQuality: AudioQuality = 'auto'
): Promise<DownloadedAudio | null> {
  const videoId = track.externalId;
  const bitrate = preferredQuality === 'sd' ? '128' : '320';
  const titleHint = `${track.artist} - ${track.title}`;

  // Tier 1: Fastest 3 independent MP3 converters raced in parallel
  const tier1 = await raceConverters([
    () => convertViaCnvCx(videoId, bitrate),
    () => convertViaCnvMp3(videoId, titleHint, preferredQuality),
    () => convertViaSaveTube(videoId),
  ]);
  if (tier1) return tier1;

  // Tier 2: 3 additional independent 320kbps MP3 backends raced in parallel
  const tier2 = await raceConverters([
    () => convertViaYt2Song(videoId, track, bitrate),
    () => convertViaConvert1s(videoId, bitrate),
    () => convertViaGmpion(videoId, bitrate),
  ]);
  if (tier2) return tier2;

  // Tier 3: Last-resort trio of MP3 converters raced in parallel
  return raceConverters([
    () => convertViaSaveNow(videoId),
    () => convertViaYtmp3Tube(videoId, bitrate),
    () => convertViaEtaCloud(videoId),
  ]);
}
