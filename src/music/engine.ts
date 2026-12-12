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

const STOP_WORDS = new Set([
  'the',
  'and',
  'feat',
  'ft',
  'with',
  'for',
  'from',
  'official',
  'audio',
  'video',
  'music',
  'track',
  'song',
  'mp3',
  'original',
]);

function significantTokens(text: string): string[] {
  const all = normalizeQuery(text)
    .split(' ')
    .filter((t) => t.length >= 2);
  const filtered = all.filter((t) => !STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : all;
}

function tokenPresent(haystackNorm: string, haystackTokens: string[], token: string): boolean {
  if (haystackTokens.includes(token)) return true;
  if (token.length >= 4 && haystackNorm.includes(token)) return true;
  // Compact match without spaces (e.g. "deaf dude" vs "deafdude" or "frozen fire" vs "frozenfire")
  if (token.length >= 4 && haystackNorm.replace(/\s+/g, '').includes(token)) return true;
  return false;
}

function splitExplicitArtistTitle(rawQuery: string): { left: string; right: string } | null {
  const m = rawQuery.trim().match(/^(.{2,60}?)\s+[-–—]\s+(.{2,80})$/);
  if (!m) return null;
  const left = m[1].trim();
  const right = m[2].trim();
  if (!left || !right) return null;
  return { left, right };
}

/**
 * Checks whether a track candidate genuinely matches the user's query (prevents sending
 * totally unrelated songs like "The Anix — Nothing Lasts Forever" for "FRØZENF!RE - THE LAST ECLIPSE"
 * or wrong-artist songs like "James Horner — Scorched Earth" for "deaf dude - SCORCHED EARTH").
 */
export function isRelevantTrackMatch(
  track: Pick<TrackCandidate, 'artist' | 'title'>,
  rawQuery: string
): boolean {
  const combinedNorm = normalizeQuery(`${track.artist} ${track.title}`);
  const combinedTokens = combinedNorm.split(' ').filter(Boolean);
  if (combinedTokens.length === 0) return false;

  const pair = splitExplicitArtistTitle(rawQuery);
  if (pair) {
    const leftTokens = significantTokens(pair.left);
    const rightTokens = significantTokens(pair.right);
    const leftHits = leftTokens.filter((t) => tokenPresent(combinedNorm, combinedTokens, t)).length;
    const rightHits = rightTokens.filter((t) => tokenPresent(combinedNorm, combinedTokens, t)).length;

    // Both sides of "Artist - Title" (in either order) MUST have at least 1 matching significant token
    if (leftTokens.length > 0 && rightTokens.length > 0) {
      if (leftHits === 0 || rightHits === 0) return false;
      return true;
    }
  }

  const qTokens = significantTokens(rawQuery);
  if (qTokens.length === 0) return true;
  const matched = qTokens.filter((t) => tokenPresent(combinedNorm, combinedTokens, t)).length;

  if (qTokens.length === 1) return matched === 1;
  if (qTokens.length === 2) return matched >= 2;
  return matched / qTokens.length >= 0.6;
}

/**
 * Scores a track candidate against the user's query and optional Deezer/iTunes canonical metadata.
 * Ensures exact studio releases beat covers, snippets, karaoke, and wrong-artist matches.
 */
export function scoreTrackCandidate(
  track: TrackCandidate,
  query: string,
  providerPriority: ProviderId[],
  canonical?: CanonicalTrackMeta | null
): number {
  const normQ = normalizeQuery(query);
  const queryTokens = significantTokens(query);
  const combined = normalizeQuery(`${track.artist} ${track.title}`);
  const combinedTokens = combined.split(' ').filter(Boolean);
  const titleNorm = normalizeQuery(track.title);
  const artistNorm = normalizeQuery(track.artist);

  let score = 0;

  // Exact or substring match bonuses
  if (combined === normQ) score += 90;
  else if (combined.includes(normQ) || normQ.includes(combined)) score += 45;
  else if (titleNorm === normQ) score += 45;

  // Token overlap ratio (word-boundary aware so "last" doesn't spuriously match "lasts")
  if (queryTokens.length > 0) {
    let matched = 0;
    for (const token of queryTokens) {
      if (tokenPresent(combined, combinedTokens, token)) matched++;
    }
    const ratio = matched / queryTokens.length;
    score += ratio * 80;
    if (matched === queryTokens.length) score += 35;
    else if (queryTokens.length >= 2 && matched < queryTokens.length) {
      score -= (queryTokens.length - matched) * 32;
    }
  }

  // Explicit "Artist - Title" verification: heavily penalize candidates missing either side
  const pair = splitExplicitArtistTitle(query);
  if (pair) {
    const leftTokens = significantTokens(pair.left);
    const rightTokens = significantTokens(pair.right);
    const leftHits = leftTokens.filter((t) => tokenPresent(combined, combinedTokens, t)).length;
    const rightHits = rightTokens.filter((t) => tokenPresent(combined, combinedTokens, t)).length;
    if (leftTokens.length > 0 && rightTokens.length > 0) {
      if (leftHits > 0 && rightHits > 0) {
        score += 35;
      } else {
        score -= 120;
      }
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

  const picked: TrackCandidate[] = [];
  const seenKeys = new Set<string>();
  const usedProviders = new Set<ProviderId>();

  const add = (t: TrackCandidate) => {
    if (picked.length >= maxCount || seenKeys.has(t.cacheKey)) return;
    picked.push(t);
    seenKeys.add(t.cacheKey);
    usedProviders.add(t.provider);
  };

  // If top track is YouTube and we ALSO found an exact direct-MP3 mirror of the same song,
  // try the 1-fetch direct MP3 mirror FIRST (instant ~300ms, saves 15+ subrequests)
  const top = tracks[0];
  const topMirrors = top.meta?.mirrors ?? [];
  if (top.provider === 'youtube') {
    for (const m of topMirrors) {
      if (m.provider !== 'youtube') add(m);
    }
    add(top);
  } else {
    add(top);
    for (const m of topMirrors) add(m);
  }

  // 2. Pick highest-ranked tracks from remaining distinct providers
  for (let i = 1; i < tracks.length && picked.length < maxCount; i++) {
    if (!usedProviders.has(tracks[i].provider)) {
      add(tracks[i]);
    }
  }

  // 3. Fill remaining slots with top overall tracks
  for (let i = 1; i < tracks.length && picked.length < maxCount; i++) {
    add(tracks[i]);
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
    // Estimate subrequests: youtube uses 2, every other provider uses 1
    const cost = activeProviders.reduce((sum, p) => sum + (p === 'youtube' ? 2 : 1), 0);
    if (ctx.budget && !ctx.budget.spend(cost)) return [];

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

  // Run audio providers AND official Deezer metadata lookup in parallel
  const metaAllowed = !ctx.budget || ctx.budget.spend(2);
  const [rawCombined, meta] = await Promise.all([
    runBatch(cleanedQuery),
    metaAllowed ? lookupCanonicalMetadata(cleanedQuery) : Promise.resolve({ best: null, items: [] }),
  ]);

  let combined = rawCombined;

  const hasStrongHit = combined.some(
    (t) =>
      isRelevantTrackMatch(t, trimmed) &&
      scoreTrackCandidate(t, trimmed, activeProviders, meta.best) >= 95
  );

  // Only retry with canonical/folded/reversed query if we still have enough subrequest budget left for downloads
  if ((!hasStrongHit || combined.length === 0) && (!ctx.budget || ctx.budget.remaining >= 18)) {
    let retryQuery: string | null = null;
    const origNorm = normalizeQuery(cleanedQuery);

    // 1. If query had stylized chars (FRØZENF!RE -> frozenfire), try ASCII-folded query first
    if (origNorm && origNorm !== cleanedQuery.toLowerCase()) {
      retryQuery = origNorm;
    }

    // 2. Otherwise try Deezer/iTunes canonical Artist + Title
    if (!retryQuery && meta.best) {
      const canonQuery = cleanSearchQuery(`${meta.best.artist} ${meta.best.title}`);
      if (canonQuery && normalizeQuery(canonQuery) !== origNorm) {
        retryQuery = canonQuery;
      }
    }

    // 3. Otherwise if user typed `Title - Artist`, try reversed `Artist Title`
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

  const scored = enriched
    .map((track) => ({
      track,
      relevant: isRelevantTrackMatch(track, trimmed),
      score: scoreTrackCandidate(track, trimmed, activeProviders, meta.best),
    }))
    .sort((a, b) => {
      if (a.relevant !== b.relevant) return a.relevant ? -1 : 1;
      return b.score - a.score;
    });

  // Never pollute results with completely unrelated junk (e.g. score < 15)
  const relevantOnly = scored.filter((e) => e.relevant);
  const kept = relevantOnly.length > 0 ? relevantOnly : scored.filter((e) => e.score >= 25);

  return deduplicateTracks(kept.map((e) => e.track)).slice(0, 24);
}

/**
 * Rescue cross-provider MP3 search when a selected candidate's primary host fails.
 * Simplifies multi-artist names (`OXBRIDGE, Maklsh` -> `OXBRIDGE`) and searches
 * alternate strict-MP3 providers (excluding the failed provider) within subrequest budget.
 */
export async function rescueSearchForCandidate(
  failedTrack: TrackCandidate,
  enabledProviders: ProviderId[],
  ctx: MusicSearchContext,
  excludeKeys: Set<string> = new Set()
): Promise<TrackCandidate[]> {
  if (ctx.budget && ctx.budget.remaining < 6) return [];

  const primaryArtist =
    failedTrack.artist.split(/[,;&/]|(?:\s+(?:feat\.?|ft\.?|x)\s+)/i)[0]?.trim() ||
    failedTrack.artist;
  const rescueQuery = cleanSearchQuery(`${primaryArtist} ${failedTrack.title}`);
  if (!rescueQuery) return [];

  const mp3BackupOrder: ProviderId[] = [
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

  // Keep rescue strictly to 1-fetch direct MP3 sources (max 4 targets) so we never blow CF's 50 limit
  const targets = mp3BackupOrder
    .filter(
      (p) =>
        p !== failedTrack.provider &&
        (enabledProviders.includes(p) || p === 'skysound' || p === 'muzofond' || p === 'drivemusic')
    )
    .slice(0, 4);

  if (targets.length === 0) return [];
  if (ctx.budget && !ctx.budget.spend(targets.length)) return [];

  const settled = await Promise.allSettled(
    targets.map((p) => searchSingleProvider(p, rescueQuery, ctx, 5))
  );

  const strictMatchQuery = `${primaryArtist} - ${failedTrack.title}`;
  const raw: TrackCandidate[] = [];
  for (const r of settled) {
    if (r.status === 'fulfilled') {
      for (const item of r.value) {
        if (excludeKeys.has(item.cacheKey)) continue;
        // Never substitute an unrelated track (e.g. "Lastlings - Last Breath" for "FRØZENF!RE - the last eclipse")
        if (!isRelevantTrackMatch(item, strictMatchQuery)) continue;
        raw.push({
          ...item,
          coverUrl: item.coverUrl ?? failedTrack.coverUrl,
          duration: item.duration > 0 ? item.duration : failedTrack.duration,
        });
      }
    }
  }

  if (raw.length === 0) return [];

  const ranked = raw
    .map((track) => ({
      track,
      score: scoreTrackCandidate(track, strictMatchQuery, targets),
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);

  return selectDiverseCandidates(deduplicateTracks(ranked), 3);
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
      3000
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
  // Reserve subrequest budget for non-YouTube downloads (YouTube manages its own wave budget)
  if (track.provider !== 'youtube' && ctx.budget) {
    const needed = track.provider === 'soundcloud' ? 3 : 1;
    if (!ctx.budget.spend(needed)) return null;
  }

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

  const allowCover = !ctx.budget || ctx.budget.spend(1);
  const [audio, thumbnail] = await Promise.all([
    audioPromise,
    allowCover ? fetchCoverThumbnail(track.coverUrl) : Promise.resolve(undefined),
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
