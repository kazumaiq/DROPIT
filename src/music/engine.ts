import { MAX_THUMB_BYTES } from '../config';
import { normalizeQuery } from '../db/repository';
import type { ProviderId } from '../types';
import {
  cleanSearchQuery,
  lookupCanonicalMetadata,
  type CanonicalTrackMeta,
} from './metadata';
import { downloadAudiusTrack, searchAudius } from './providers/audius';
import { downloadCustomTrack, searchCustomApi } from './providers/custom';
import { downloadDriveMusicTrack, searchDriveMusic } from './providers/drivemusic';
import { downloadHitmotopTrack, searchHitmotop } from './providers/hitmotop';
import { downloadJioSaavnTrack, searchJioSaavn } from './providers/jiosaavn';
import { downloadMorsMusicTrack, searchMorsMusic } from './providers/morsmusic';
import { downloadMp3xaTrack, searchMp3xa } from './providers/mp3xa';
import { downloadMuzmoTrack, searchMuzmo } from './providers/muzmo';
import { downloadMuzofondTrack, searchMuzofond } from './providers/muzofond';
import { downloadDirectMp3, searchSkySound } from './providers/skysound';
import {
  downloadSoundCloudTrack,
  resolveSoundCloudUrl,
  searchSoundCloud,
} from './providers/soundcloud';
import {
  downloadYouTubeTrack,
  extractYouTubeVideoId,
  resolveYouTubeUrl,
  searchYouTube,
} from './providers/youtube';
import {
  BROWSER_USER_AGENT,
  fetchWithTimeout,
  type DownloadedAudio,
  type MusicSearchContext,
  type ProviderHealthResult,
  type TrackCandidate,
} from './types';

const VERSION_TAG_RE =
  /\b(slowed|sped\s*up|speed\s*up|nightcore|remix|reverb|instrumental|инструментал|минус|минусовка|караоке|karaoke|bass\s*boost(?:ed)?|8d|live|acoustic|cover|кавер|tribute|пародия|extended\s*mix|club\s*mix)\b/gi;

function extractVersionTags(text: string): string {
  const tags = text.toLowerCase().match(VERSION_TAG_RE);
  if (!tags) return '';
  return [...new Set(tags.map((t) => t.replace(/\s+/g, '')))].sort().join(',');
}

/**
 * Scores a track candidate against the user's query and optional Deezer/iTunes canonical metadata.
 * Ensures exact studio releases beat covers, snippets, karaoke, and random artist-only matches.
 */
export function scoreTrackCandidate(
  track: TrackCandidate,
  query: string,
  providerPriority: ProviderId[],
  canonical?: CanonicalTrackMeta | null
): number {
  const normQ = normalizeQuery(query);
  const queryTokens = normQ.split(' ').filter((t) => t.length >= 2);
  const combined = normalizeQuery(`${track.artist} ${track.title}`);
  const titleNorm = normalizeQuery(track.title);
  const artistNorm = normalizeQuery(track.artist);

  let score = 0;

  // Exact or substring match bonuses
  if (combined === normQ) score += 85;
  else if (combined.includes(normQ) || normQ.includes(combined)) score += 45;
  else if (titleNorm === normQ) score += 50;

  // Token overlap ratio (critical for reversed queries like "You - kazumaiq" vs "kazumaiq - You")
  if (queryTokens.length > 0) {
    let matched = 0;
    for (const token of queryTokens) {
      if (combined.includes(token)) matched++;
    }
    const ratio = matched / queryTokens.length;
    score += ratio * 75;
    if (matched === queryTokens.length) score += 30;
    else if (queryTokens.length >= 2 && matched < queryTokens.length) {
      // Penalize partial matches when user gave both artist and title
      score -= (queryTokens.length - matched) * 28;
    }
  }

  // Boost if artist field matches one of the query tokens
  if (queryTokens.some((t) => artistNorm.includes(t))) {
    score += 12;
  }

  // Canonical Deezer/iTunes studio metadata boost
  if (canonical) {
    const canonArtist = normalizeQuery(canonical.artist);
    const canonTitle = normalizeQuery(canonical.title);
    const matchesCanonArtist = canonArtist && combined.includes(canonArtist);
    const matchesCanonTitle = canonTitle && combined.includes(canonTitle);
    if (matchesCanonArtist && matchesCanonTitle) {
      score += 35;
      if (canonical.duration > 0 && track.duration > 0) {
        const diff = Math.abs(track.duration - canonical.duration);
        if (diff <= 6) score += 18;
        else if (diff > 30) score -= 12;
      }
    }
  }

  // Version alignment: if user didn't ask for slowed/sped-up/remix/cover/karaoke, penalize variants
  const qTags = extractVersionTags(query);
  const tTags = extractVersionTags(`${track.title} ${track.artist}`);
  if (qTags && tTags.includes(qTags)) {
    score += 22;
  } else if (!qTags && tTags) {
    score -= 22;
  }

  // Full duration vs 30s preview/snippet
  if (track.isPreview) {
    score -= 80;
  }
  if (track.duration > 0) {
    if (track.duration < 35) score -= 50;
    else if (track.duration >= 50 && track.duration <= 600) score += 15;
    else if (track.duration > 900) score -= 25;
  }

  // Provider priority tie-breaker
  const idx = providerPriority.indexOf(track.provider);
  if (idx >= 0) {
    score += Math.max(0, 14 - idx * 1.5);
  }

  return score;
}

/**
 * Deduplicates near-identical tracks while preserving up to 3 cross-provider mirrors
 * of the exact same song in `meta.mirrors` for seamless failover if one host fails.
 */
export function deduplicateTracks(tracks: TrackCandidate[]): TrackCandidate[] {
  const bySignature = new Map<string, TrackCandidate>();
  const out: TrackCandidate[] = [];

  for (const t of tracks) {
    const versionKey = extractVersionTags(t.title);
    const sig = `${normalizeQuery(t.artist)}::${normalizeQuery(t.title)}::${versionKey}`;
    const existing = bySignature.get(sig);
    if (existing) {
      const mirrors = existing.meta?.mirrors ?? [];
      if (
        t.provider !== existing.provider &&
        mirrors.length < 3 &&
        !mirrors.some((m) => m.provider === t.provider)
      ) {
        const cleanMirror: TrackCandidate = {
          ...t,
          meta: t.meta ? { ...t.meta, mirrors: undefined } : undefined,
        };
        existing.meta = {
          ...existing.meta,
          mirrors: [...mirrors, cleanMirror],
        };
      }
      continue;
    }

    const cloned: TrackCandidate = {
      ...t,
      meta: t.meta ? { ...t.meta } : undefined,
    };
    bySignature.set(sig, cloned);
    out.push(cloned);
  }

  return out;
}

/**
 * Selects up to `maxCount` download candidates favoring cross-provider mirrors of the
 * top match first, then diverse providers from the remaining results.
 */
export function selectDiverseCandidates(
  tracks: TrackCandidate[],
  maxCount = 5
): TrackCandidate[] {
  if (tracks.length === 0) return [];

  const picked: TrackCandidate[] = [tracks[0]];
  const seenKeys = new Set<string>([tracks[0].cacheKey]);
  const usedProviders = new Set<ProviderId>([tracks[0].provider]);

  // 1. Prioritize exact same-song mirrors from alternate providers first
  for (const mirror of tracks[0].meta?.mirrors ?? []) {
    if (picked.length >= maxCount) break;
    if (!seenKeys.has(mirror.cacheKey)) {
      picked.push(mirror);
      seenKeys.add(mirror.cacheKey);
      usedProviders.add(mirror.provider);
    }
  }

  // 2. Pick highest-ranked tracks from remaining distinct providers
  for (let i = 1; i < tracks.length && picked.length < maxCount; i++) {
    if (!usedProviders.has(tracks[i].provider) && !seenKeys.has(tracks[i].cacheKey)) {
      picked.push(tracks[i]);
      seenKeys.add(tracks[i].cacheKey);
      usedProviders.add(tracks[i].provider);
    }
  }

  // 3. Fill remaining slots with top overall tracks
  for (let i = 1; i < tracks.length && picked.length < maxCount; i++) {
    if (!seenKeys.has(tracks[i].cacheKey)) {
      picked.push(tracks[i]);
      seenKeys.add(tracks[i].cacheKey);
    }
  }

  return picked;
}

async function searchSingleProvider(
  provider: ProviderId,
  query: string,
  ctx: MusicSearchContext,
  limit = 10
): Promise<TrackCandidate[]> {
  switch (provider) {
    case 'youtube':
      return searchYouTube(query, limit);
    case 'skysound':
      return searchSkySound(query, limit);
    case 'muzofond':
      return searchMuzofond(query, limit);
    case 'drivemusic':
      return searchDriveMusic(query, limit);
    case 'morsmusic':
      return searchMorsMusic(query, limit);
    case 'mp3xa':
      return searchMp3xa(query, limit);
    case 'muzmo':
      return searchMuzmo(query, limit);
    case 'soundcloud':
      return searchSoundCloud(query, ctx, limit);
    case 'jiosaavn':
      return searchJioSaavn(query, ctx.quality, limit);
    case 'audius':
      return searchAudius(query, limit);
    case 'hitmotop':
      return searchHitmotop(query, limit);
    case 'custom':
      return ctx.customApiUrl ? searchCustomApi(query, ctx.customApiUrl, limit) : [];
  }
}

function enrichTrackWithMetadata(
  track: TrackCandidate,
  metaItems: CanonicalTrackMeta[]
): TrackCandidate {
  if (track.coverUrl && track.duration > 0) return track;
  const comb = normalizeQuery(`${track.artist} ${track.title}`);

  for (const m of metaItems) {
    const mArtist = normalizeQuery(m.artist);
    const mTitle = normalizeQuery(m.title);
    if (mArtist && mTitle && comb.includes(mArtist) && comb.includes(mTitle)) {
      return {
        ...track,
        coverUrl: track.coverUrl ?? m.coverUrl,
        duration: track.duration > 0 ? track.duration : m.duration,
      };
    }
  }
  return track;
}

/**
 * Searches all enabled providers in parallel alongside Deezer/iTunes canonical metadata.
 * Cleans punctuation separators (`Artist - Track` -> `Artist Track`) and automatically
 * retries with canonical Artist + Title if a reversed or slightly misspelled query returned empty.
 */
export async function searchAllProviders(
  query: string,
  enabledProviders: ProviderId[],
  ctx: MusicSearchContext
): Promise<TrackCandidate[]> {
  const trimmed = query.trim();

  // Direct SoundCloud URL handling
  if (/^https?:\/\/(?:(?:www|m|on)\.)?soundcloud\.com\//i.test(trimmed)) {
    const resolved = await resolveSoundCloudUrl(trimmed, ctx);
    return resolved ? [resolved] : [];
  }

  // Direct YouTube / YouTube Music URL handling
  if (extractYouTubeVideoId(trimmed)) {
    const resolved = await resolveYouTubeUrl(trimmed);
    return resolved ? [resolved] : [];
  }

  const activeProviders = enabledProviders.filter(
    (p) => p !== 'custom' || Boolean(ctx.customApiUrl?.trim())
  );
  if (activeProviders.length === 0) return [];

  const cleanedQuery = cleanSearchQuery(trimmed) || trimmed;

  const runBatch = async (q: string): Promise<TrackCandidate[]> => {
    const settled = await Promise.allSettled(
      activeProviders.map((provider) => searchSingleProvider(provider, q, ctx, 10))
    );
    const out: TrackCandidate[] = [];
    for (const r of settled) {
      if (r.status === 'fulfilled' && r.value.length > 0) {
        out.push(...r.value);
      }
    }
    return out;
  };

  // Run audio providers AND official Deezer/iTunes metadata lookup in parallel
  const [rawCombined, meta] = await Promise.all([
    runBatch(cleanedQuery),
    lookupCanonicalMetadata(cleanedQuery),
  ]);

  let combined = rawCombined;

  const hasStrongHit = combined.some(
    (t) => scoreTrackCandidate(t, cleanedQuery, activeProviders, meta.best) >= 95
  );

  // If raw query found nothing (or only weak non-matching hits):
  // 1) Retry with Deezer/iTunes canonical `Artist Title` if available
  // 2) Otherwise if user typed `Title - Artist`, retry reversed `Artist Title`
  if (!hasStrongHit || combined.length === 0) {
    let retryQuery: string | null = null;
    const origNorm = normalizeQuery(cleanedQuery);

    if (meta.best) {
      const canonQuery = cleanSearchQuery(`${meta.best.artist} ${meta.best.title}`);
      if (canonQuery && normalizeQuery(canonQuery) !== origNorm) {
        retryQuery = canonQuery;
      }
    }

    if (!retryQuery) {
      const dashParts = trimmed.match(/^(.{2,60}?)\s+[-–—]\s+(.{2,60})$/);
      if (dashParts) {
        const reversed = cleanSearchQuery(`${dashParts[2]} ${dashParts[1]}`);
        if (reversed && normalizeQuery(reversed) !== origNorm) {
          retryQuery = reversed;
        }
      }
    }

    if (retryQuery) {
      const retryHits = await runBatch(retryQuery);
      if (retryHits.length > 0) {
        combined = [...combined, ...retryHits];
      }
    }
  }

  if (combined.length === 0) return [];

  // Enrich MP3 results with crisp official album covers & durations
  const enriched =
    meta.items.length > 0
      ? combined.map((t) => enrichTrackWithMetadata(t, meta.items))
      : combined;

  const ranked = enriched
    .map((track) => ({
      track,
      score: scoreTrackCandidate(track, cleanedQuery, activeProviders, meta.best),
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);

  return deduplicateTracks(ranked).slice(0, 24);
}

/**
 * Rescue cross-provider MP3 search when a selected candidate's primary host fails.
 * Simplifies multi-artist names (`OXBRIDGE, Maklsh` -> `OXBRIDGE`) and searches
 * alternate strict-MP3 providers (excluding the failed provider) for the exact same song.
 */
export async function rescueSearchForCandidate(
  failedTrack: TrackCandidate,
  enabledProviders: ProviderId[],
  ctx: MusicSearchContext,
  excludeKeys: Set<string> = new Set()
): Promise<TrackCandidate[]> {
  const primaryArtist = failedTrack.artist.split(/[,;&/]|(?:\s+(?:feat\.?|ft\.?|x)\s+)/i)[0]?.trim() || failedTrack.artist;
  const rescueQuery = cleanSearchQuery(`${primaryArtist} ${failedTrack.title}`);
  if (!rescueQuery) return [];

  const mp3BackupOrder: ProviderId[] = [
    'youtube',
    'skysound',
    'muzofond',
    'drivemusic',
    'morsmusic',
    'mp3xa',
    'muzmo',
    'soundcloud',
    'audius',
    'hitmotop',
  ];

  // Include all enabled strict-MP3 providers + fallback direct MP3 sites, skipping the failed provider
  const targets = mp3BackupOrder.filter(
    (p) => p !== failedTrack.provider && (enabledProviders.includes(p) || p === 'youtube' || p === 'skysound' || p === 'muzofond' || p === 'drivemusic')
  );

  const settled = await Promise.allSettled(
    targets.map((p) => searchSingleProvider(p, rescueQuery, ctx, 5))
  );

  const raw: TrackCandidate[] = [];
  for (const r of settled) {
    if (r.status === 'fulfilled') {
      for (const item of r.value) {
        if (!excludeKeys.has(item.cacheKey)) {
          raw.push({
            ...item,
            coverUrl: item.coverUrl ?? failedTrack.coverUrl,
            duration: item.duration > 0 ? item.duration : failedTrack.duration,
          });
        }
      }
    }
  }

  if (raw.length === 0) return [];

  const ranked = raw
    .map((track) => ({
      track,
      score: scoreTrackCandidate(track, rescueQuery, targets),
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);

  return selectDiverseCandidates(deduplicateTracks(ranked), 4);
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
      case 'youtube':
        return downloadYouTubeTrack(track, ctx.quality, ctx);
      case 'skysound':
        return downloadDirectMp3(track, 'https://skysound7.net/');
      case 'muzofond':
        return downloadMuzofondTrack(track);
      case 'drivemusic':
        return downloadDriveMusicTrack(track);
      case 'morsmusic':
        return downloadMorsMusicTrack(track);
      case 'mp3xa':
        return downloadMp3xaTrack(track);
      case 'muzmo':
        return downloadMuzmoTrack(track);
      case 'soundcloud':
        return downloadSoundCloudTrack(track, ctx);
      case 'jiosaavn':
        return downloadJioSaavnTrack(track, ctx.quality);
      case 'audius':
        return downloadAudiusTrack(track);
      case 'hitmotop':
        return downloadHitmotopTrack(track);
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
