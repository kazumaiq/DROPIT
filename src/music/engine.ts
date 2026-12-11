import { MAX_THUMB_BYTES } from '../config';
import { normalizeQuery } from '../db/repository';
import type { ProviderId } from '../types';
import { downloadAudiusTrack, searchAudius } from './providers/audius';
import { downloadCustomTrack, searchCustomApi } from './providers/custom';
import { downloadHitmotopTrack, searchHitmotop } from './providers/hitmotop';
import { downloadJioSaavnTrack, searchJioSaavn } from './providers/jiosaavn';
import {
  downloadSoundCloudTrack,
  resolveSoundCloudUrl,
  searchSoundCloud,
} from './providers/soundcloud';
import {
  BROWSER_USER_AGENT,
  fetchWithTimeout,
  type DownloadedAudio,
  type MusicSearchContext,
  type ProviderHealthResult,
  type TrackCandidate,
} from './types';

const VERSION_TAG_RE =
  /\b(slowed|sped\s*up|speed\s*up|nightcore|remix|reverb|instrumental|bass\s*boosted|8d|live|acoustic|cover|karaoke)\b/gi;

function extractVersionTags(text: string): string {
  const tags = text.toLowerCase().match(VERSION_TAG_RE);
  if (!tags) return '';
  return [...new Set(tags.map((t) => t.replace(/\s+/g, '')))].sort().join(',');
}

/**
 * Scores a track candidate against the user's query so exact full tracks beat covers, snippets, and mismatches.
 */
export function scoreTrackCandidate(
  track: TrackCandidate,
  query: string,
  providerPriority: ProviderId[]
): number {
  const normQ = normalizeQuery(query);
  const queryTokens = normQ.split(' ').filter((t) => t.length >= 2);
  const combined = normalizeQuery(`${track.artist} ${track.title}`);
  const titleNorm = normalizeQuery(track.title);
  const artistNorm = normalizeQuery(track.artist);

  let score = 0;

  // Exact or substring match bonuses
  if (combined === normQ) score += 80;
  else if (combined.includes(normQ) || normQ.includes(combined)) score += 45;
  else if (titleNorm === normQ) score += 50;

  // Token overlap ratio
  if (queryTokens.length > 0) {
    let matched = 0;
    for (const token of queryTokens) {
      if (combined.includes(token)) matched++;
    }
    const ratio = matched / queryTokens.length;
    score += ratio * 60;
    if (matched === queryTokens.length) score += 20;
  }

  // Slight boost if artist field matches one of the query tokens
  if (queryTokens.some((t) => artistNorm.includes(t))) {
    score += 10;
  }

  // Version alignment: if user didn't ask for slowed/sped-up/remix/cover, prefer original
  const qTags = extractVersionTags(query);
  const tTags = extractVersionTags(`${track.title} ${track.artist}`);
  if (qTags && tTags.includes(qTags)) {
    score += 18;
  } else if (!qTags && tTags) {
    score -= 14;
  }

  // Full duration vs 30s preview/snippet
  if (track.isPreview) {
    score -= 70;
  }
  if (track.duration > 0) {
    if (track.duration < 35) score -= 50;
    else if (track.duration >= 55 && track.duration <= 600) score += 15;
    else if (track.duration > 900) score -= 20; // Long DJ mixes/podcasts
  }

  // Provider priority tie-breaker
  const idx = providerPriority.indexOf(track.provider);
  if (idx >= 0) {
    score += Math.max(0, 12 - idx * 3);
  }

  return score;
}

/**
 * Deduplicates near-identical tracks across providers while keeping distinct versions (e.g. Slowed vs Original).
 */
export function deduplicateTracks(tracks: TrackCandidate[]): TrackCandidate[] {
  const seen = new Set<string>();
  const out: TrackCandidate[] = [];

  for (const t of tracks) {
    const versionKey = extractVersionTags(t.title);
    const sig = `${normalizeQuery(t.artist)}::${normalizeQuery(t.title)}::${versionKey}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(t);
  }

  return out;
}

async function searchSingleProvider(
  provider: ProviderId,
  query: string,
  ctx: MusicSearchContext,
  limit = 10
): Promise<TrackCandidate[]> {
  switch (provider) {
    case 'soundcloud':
      return searchSoundCloud(query, ctx, limit);
    case 'hitmotop':
      return searchHitmotop(query, limit);
    case 'jiosaavn':
      return searchJioSaavn(query, ctx.quality, limit);
    case 'audius':
      return searchAudius(query, limit);
    case 'custom':
      return ctx.customApiUrl ? searchCustomApi(query, ctx.customApiUrl, limit) : [];
  }
}

/**
 * Searches all enabled providers in parallel, merges, scores, and deduplicates results.
 */
export async function searchAllProviders(
  query: string,
  enabledProviders: ProviderId[],
  ctx: MusicSearchContext
): Promise<TrackCandidate[]> {
  // Direct SoundCloud URL handling
  if (/^https?:\/\/(?:(?:www|m|on)\.)?soundcloud\.com\//i.test(query.trim())) {
    const resolved = await resolveSoundCloudUrl(query.trim(), ctx);
    return resolved ? [resolved] : [];
  }

  const activeProviders = enabledProviders.filter(
    (p) => p !== 'custom' || Boolean(ctx.customApiUrl?.trim())
  );
  if (activeProviders.length === 0) return [];

  const settled = await Promise.allSettled(
    activeProviders.map((provider) => searchSingleProvider(provider, query, ctx, 10))
  );

  const combined: TrackCandidate[] = [];
  for (const result of settled) {
    if (result.status === 'fulfilled' && result.value.length > 0) {
      combined.push(...result.value);
    }
  }

  if (combined.length === 0) return [];

  const ranked = combined
    .map((track) => ({
      track,
      score: scoreTrackCandidate(track, query, activeProviders),
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);

  return deduplicateTracks(ranked).slice(0, 24);
}

/**
 * Fetches small JPEG thumbnail bytes for Telegram audio cover art (<= 190 KB).
 */
async function fetchCoverThumbnail(
  coverUrl: string | null
): Promise<{ data: Uint8Array; filename: string; mimeType: string } | undefined> {
  if (!coverUrl || !/^https?:\/\//i.test(coverUrl)) return undefined;
  try {
    const res = await fetchWithTimeout(
      coverUrl,
      { headers: { 'user-agent': BROWSER_USER_AGENT } },
      3500
    );
    if (!res.ok) return undefined;
    const len = Number.parseInt(res.headers.get('content-length') || '0', 10);
    if (len > MAX_THUMB_BYTES) return undefined;

    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength < 500 || bytes.byteLength > MAX_THUMB_BYTES) return undefined;

    const ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const isPng = ct.includes('png');
    return {
      data: bytes,
      filename: isPng ? 'cover.png' : 'cover.jpg',
      mimeType: isPng ? 'image/png' : 'image/jpeg',
    };
  } catch {
    return undefined;
  }
}

/**
 * Downloads the audio stream and cover thumbnail for a specific TrackCandidate.
 */
export async function downloadTrack(
  track: TrackCandidate,
  ctx: MusicSearchContext
): Promise<DownloadedAudio | null> {
  const audioPromise = (async (): Promise<DownloadedAudio | null> => {
    switch (track.provider) {
      case 'soundcloud':
        return downloadSoundCloudTrack(track, ctx);
      case 'hitmotop':
        return downloadHitmotopTrack(track);
      case 'jiosaavn':
        return downloadJioSaavnTrack(track, ctx.quality);
      case 'audius':
        return downloadAudiusTrack(track);
      case 'custom':
        return downloadCustomTrack(track);
    }
  })();

  const [audio, thumbnail] = await Promise.all([
    audioPromise,
    fetchCoverThumbnail(track.coverUrl),
  ]);

  if (!audio) return null;
  return {
    ...audio,
    thumbnail,
  };
}

/**
 * Live health diagnostic run from the Admin Panel across all configured providers.
 */
export async function checkProvidersHealth(
  providers: ProviderId[],
  ctx: MusicSearchContext,
  testQuery = 'Kordhell Murder In My Mind'
): Promise<ProviderHealthResult[]> {
  return Promise.all(
    providers.map(async (provider): Promise<ProviderHealthResult> => {
      if (provider === 'custom' && !ctx.customApiUrl?.trim()) {
        return {
          provider,
          ok: false,
          latencyMs: 0,
          count: 0,
          error: 'URL не задан',
        };
      }
      const start = Date.now();
      try {
        const items = await searchSingleProvider(provider, testQuery, ctx, 5);
        const latencyMs = Date.now() - start;
        return {
          provider,
          ok: items.length > 0,
          latencyMs,
          count: items.length,
          error: items.length === 0 ? 'Пустой ответ' : undefined,
        };
      } catch (err) {
        return {
          provider,
          ok: false,
          latencyMs: Date.now() - start,
          count: 0,
          error: err instanceof Error ? err.message.slice(0, 80) : 'Ошибка',
        };
      }
    })
  );
}
