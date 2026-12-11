import { MAX_AUDIO_BYTES } from '../../config';
import type { AudioQuality } from '../../types';
import {
  BROWSER_USER_AGENT,
  fetchWithTimeout,
  isValidAudioBytes,
  type DownloadedAudio,
  type TrackCandidate,
} from '../types';

const YT_API_BASE = 'https://youtubei.googleapis.com/youtubei/v1';
const YTM_SEARCH_URL = 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false';
const YT_SEARCH_URL = `${YT_API_BASE}/search?prettyPrint=false`;
const YT_PLAYER_URL = `${YT_API_BASE}/player?prettyPrint=false`;

// Verified search params from lavalink-devs/youtube-source
const YTM_SONGS_PARAMS = 'Eg-KAQwIARAAGAAgACgAMABqChADEAQQCRAFEAo=';
const YT_VIDEOS_PARAMS = 'EgIQAfABAQ==';

const PIPED_FALLBACK_INSTANCES = [
  'https://api.piped.private.coffee',
  'https://pipedapi.phoenixthrush.com',
];

const YOUTUBE_URL_RE =
  /(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|embed\/)|youtu\.be\/|music\.youtube\.com\/watch\?[^\s]*v=)([a-zA-Z0-9_-]{11})/i;

export function extractYouTubeVideoId(input: string): string | null {
  const m = input.trim().match(YOUTUBE_URL_RE);
  return m ? m[1] : null;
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
  let clean = raw
    .replace(/\s*\((?:official\s+)?(?:music\s+)?(?:video|audio|lyric(?:s)?(?:\s+video)?|visualizer|hd|4k)\)/gi, '')
    .replace(/\s*\[(?:official\s+)?(?:music\s+)?(?:video|audio|lyric(?:s)?(?:\s+video)?|visualizer|hd|4k)\]/gi, '')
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

  const sections =
    tabs[0]?.tabRenderer?.content?.sectionListRenderer?.contents ?? [];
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

      const titleRun =
        cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0];
      const title = String(titleRun?.text || '').trim();
      const videoId: string | undefined =
        titleRun?.navigationEndpoint?.watchEndpoint?.videoId ??
        renderer?.playlistItemData?.videoId;

      if (!videoId || !title || seen.has(videoId)) continue;
      seen.add(videoId);

      const metaRuns =
        cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
      let artist = 'Unknown Artist';
      let duration = 0;

      if (Array.isArray(metaRuns) && metaRuns.length > 0) {
        // Skip type prefixes like "Song · " if present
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
          if (artistCandidates.length === 0 || r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType === 'MUSIC_PAGE_TYPE_ARTIST') {
            artistCandidates.push(txt);
          }
        }
        if (artistCandidates.length > 0) {
          artist = artistCandidates.slice(0, 2).join(', ');
        }
      }

      const thumbs =
        renderer?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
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
        quality: 'M4A HQ',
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
    root?.contents?.twoColumnSearchResultsRenderer?.primaryContents
      ?.sectionListRenderer?.contents;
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

      const durText =
        v.lengthText?.simpleText ?? v.lengthText?.runs?.[0]?.text ?? '';
      const duration = parseDurationText(durText);
      // Skip livestreams (duration 0) or ultra-long mixes (>15 min)
      if (duration <= 0 || duration > 900) continue;

      const rawTitle =
        v.title?.runs?.[0]?.text ?? v.title?.simpleText ?? '';
      const rawAuthor =
        v.ownerText?.runs?.[0]?.text ??
        v.longBylineText?.runs?.[0]?.text ??
        'YouTube';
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
        quality: 'M4A',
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

interface InnerTubeClientSpec {
  name: string;
  userAgent: string;
  client: Record<string, unknown>;
  params?: string;
}

// Verified 2026 client ladder from lavalink-devs/youtube-source (IOS 21.32.4, ANDROID_VR 1.64.34, ANDROID_MUSIC 7.27.52)
const PLAYER_CLIENTS: InnerTubeClientSpec[] = [
  {
    name: 'IOS_NO_PARAMS',
    userAgent: 'com.google.ios.youtube/21.32.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)',
    client: {
      clientName: 'IOS',
      clientVersion: '21.32.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.1.0.22B83',
      hl: 'en',
      gl: 'US',
    },
  },
  {
    name: 'IOS_WEB_PARAMS',
    userAgent: 'com.google.ios.youtube/21.32.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)',
    client: {
      clientName: 'IOS',
      clientVersion: '21.32.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.1.0.22B83',
      hl: 'en',
      gl: 'US',
    },
    params: '2AMB',
  },
  {
    name: 'ANDROID_VR',
    userAgent: 'com.google.android.apps.youtube.vr.pico/1.64.34 (Linux; U; Android 10; en_US; A8110 Build/5.13.7) gzip',
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.64.34',
      androidSdkVersion: 29,
      deviceMake: 'Pico',
      deviceModel: 'A8110',
      osName: 'Android',
      osVersion: '10',
      hl: 'en',
      gl: 'US',
    },
  },
  {
    name: 'ANDROID_MUSIC',
    userAgent: 'com.google.android.apps.youtube.music/7.27.52 (Linux; U; Android 10) gzip',
    client: {
      clientName: 'ANDROID_MUSIC',
      clientVersion: '7.27.52',
      androidSdkVersion: 29,
      osName: 'Android',
      osVersion: '10',
      hl: 'en',
      gl: 'US',
    },
  },
];

interface YtAdaptiveFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  contentLength?: string;
}

function pickBestAudioFormat(
  formats: YtAdaptiveFormat[],
  preferredQuality: AudioQuality
): YtAdaptiveFormat | null {
  // Telegram natively plays MP4/M4A (AAC-LC: itag 140 / 141 / 139) on iOS, Android, Desktop
  const m4aFormats = formats.filter((f) => {
    if (typeof f.url !== 'string' || !f.url.startsWith('http')) return false;
    if (!(f.mimeType || '').toLowerCase().includes('audio/mp4')) return false;
    const len = f.contentLength ? Number.parseInt(f.contentLength, 10) : 0;
    return !len || len <= MAX_AUDIO_BYTES;
  });

  if (m4aFormats.length === 0) return null;

  const sorted = [...m4aFormats].sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  if (preferredQuality === 'sd') {
    return sorted[sorted.length - 1];
  }
  return sorted[0];
}

export async function resolveYouTubeUrl(url: string): Promise<TrackCandidate | null> {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) return null;

  for (const spec of PLAYER_CLIENTS.slice(0, 2)) {
    try {
      const res = await fetchWithTimeout(
        YT_PLAYER_URL,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': spec.userAgent,
          },
          body: JSON.stringify({
            context: { client: spec.client, user: { lockedSafetyMode: false } },
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
            ...(spec.params ? { params: spec.params } : {}),
          }),
        },
        4500
      );
      if (!res.ok) continue;
      const data = (await res.json()) as Record<string, any>;
      const details = data?.videoDetails;
      if (!details?.title) continue;

      const { artist, title } = cleanYouTubeTitle(
        String(details.title),
        String(details.author || 'YouTube')
      );
      return {
        cacheKey: `yt:${videoId}`,
        provider: 'youtube',
        externalId: videoId,
        title,
        artist,
        duration: Number.parseInt(String(details.lengthSeconds || '0'), 10) || 0,
        quality: 'M4A HQ',
        coverUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        sourceUrl: `https://music.youtube.com/watch?v=${videoId}`,
        streamUrl: null,
      };
    } catch {
      // Try next client
    }
  }

  return {
    cacheKey: `yt:${videoId}`,
    provider: 'youtube',
    externalId: videoId,
    title: `YouTube Track ${videoId}`,
    artist: 'YouTube',
    duration: 0,
    quality: 'M4A',
    coverUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
    streamUrl: null,
  };
}

async function fetchStreamBytes(url: string, userAgent: string): Promise<Uint8Array | null> {
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        'user-agent': userAgent,
        accept: '*/*',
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
  return data;
}

export async function downloadYouTubeTrack(
  track: TrackCandidate,
  preferredQuality: AudioQuality = 'auto'
): Promise<DownloadedAudio | null> {
  const videoId = track.externalId;

  // 1. Try InnerTube player client ladder (IOS 21.32.4 -> ANDROID_VR 1.64.34 -> ANDROID_MUSIC 7.27.52)
  for (const spec of PLAYER_CLIENTS) {
    try {
      const res = await fetchWithTimeout(
        YT_PLAYER_URL,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': spec.userAgent,
          },
          body: JSON.stringify({
            context: {
              client: spec.client,
              user: { lockedSafetyMode: false },
            },
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
            ...(spec.params ? { params: spec.params } : {}),
          }),
        },
        4500
      );
      if (!res.ok) continue;

      const data = (await res.json()) as Record<string, any>;
      if (data?.playabilityStatus?.status !== 'OK') continue;

      const adaptive: YtAdaptiveFormat[] = data?.streamingData?.adaptiveFormats ?? [];
      const best = pickBestAudioFormat(adaptive, preferredQuality);
      if (!best?.url) continue;

      const bytes = await fetchStreamBytes(best.url, spec.userAgent);
      if (!bytes) continue;

      const kbps = best.bitrate ? `${Math.round(best.bitrate / 1000)}k` : 'HQ';
      return {
        data: bytes,
        mimeType: 'audio/mp4',
        ext: 'm4a',
        quality: `M4A ${kbps}`,
        size: bytes.byteLength,
      };
    } catch {
      // Try next InnerTube client
    }
  }

  // 2. Fallback to public Piped API instances if Google blocks this Worker edge IP
  for (const host of PIPED_FALLBACK_INSTANCES) {
    try {
      const res = await fetchWithTimeout(
        `${host}/streams/${encodeURIComponent(videoId)}`,
        { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
        5000
      );
      if (!res.ok) continue;

      const json = (await res.json()) as {
        audioStreams?: Array<{ url?: string; mimeType?: string; bitrate?: number }>;
      };
      const streams = (json.audioStreams ?? [])
        .filter((s) => s.url && (s.mimeType || '').toLowerCase().includes('audio/mp4'))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

      for (const s of streams.slice(0, 2)) {
        if (!s.url) continue;
        const bytes = await fetchStreamBytes(s.url, BROWSER_USER_AGENT);
        if (bytes) {
          const kbps = s.bitrate ? `${Math.round(s.bitrate / 1000)}k` : 'HQ';
          return {
            data: bytes,
            mimeType: 'audio/mp4',
            ext: 'm4a',
            quality: `M4A ${kbps}`,
            size: bytes.byteLength,
          };
        }
      }
    } catch {
      // Try next fallback instance
    }
  }

  return null;
}
