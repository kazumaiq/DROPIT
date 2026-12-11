import { normalizeQuery } from '../db/repository';
import { BROWSER_USER_AGENT, fetchWithTimeout } from './types';

export interface CanonicalTrackMeta {
  artist: string;
  title: string;
  duration: number;
  coverUrl: string | null;
  popularity: number;
  source: 'deezer' | 'itunes';
}

interface DeezerSearchItem {
  title?: string;
  duration?: number;
  rank?: number;
  artist?: { name?: string };
  album?: { cover_big?: string; cover_medium?: string };
}

interface ItunesSearchItem {
  trackName?: string;
  artistName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
}

/**
 * Strips punctuation separators (`kazumaiq - You` -> `kazumaiq You`) so MP3/DSP searches
 * never misinterpret `-` as a boolean exclusion operator.
 */
export function cleanSearchQuery(raw: string): string {
  return raw
    .replace(/[\u2010-\u2015\-–—|_•·,;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchDeezerMetadata(query: string): Promise<CanonicalTrackMeta[]> {
  try {
    const res = await fetchWithTimeout(
      `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=6`,
      { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
      2500
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { data?: DeezerSearchItem[] };
    const out: CanonicalTrackMeta[] = [];
    for (const item of json.data ?? []) {
      if (!item.title || !item.artist?.name) continue;
      out.push({
        artist: item.artist.name.trim(),
        title: item.title.trim(),
        duration: Math.round(item.duration || 0),
        coverUrl: item.album?.cover_big ?? item.album?.cover_medium ?? null,
        popularity: item.rank || 0,
        source: 'deezer',
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchItunesMetadata(query: string): Promise<CanonicalTrackMeta[]> {
  try {
    const res = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=6`,
      { headers: { 'user-agent': BROWSER_USER_AGENT, accept: 'application/json' } },
      2500
    );
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: ItunesSearchItem[] };
    const out: CanonicalTrackMeta[] = [];
    for (const item of json.results ?? []) {
      if (!item.trackName || !item.artistName) continue;
      const art = item.artworkUrl100
        ? item.artworkUrl100.replace(/100x100bb/i, '500x500bb')
        : null;
      out.push({
        artist: item.artistName.trim(),
        title: item.trackName.trim(),
        duration: Math.round((item.trackTimeMillis || 0) / 1000),
        coverUrl: art,
        popularity: 50_000,
        source: 'itunes',
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Fetches official canonical track metadata from Deezer + iTunes in parallel (<300ms).
 * Used to normalize reversed queries (`You - kazumaiq` -> `kazumaiq You`),
 * rank official studio releases above karaoke/covers, and attach crisp album covers to MP3s.
 */
export async function lookupCanonicalMetadata(
  query: string
): Promise<{ best: CanonicalTrackMeta | null; items: CanonicalTrackMeta[] }> {
  const cleaned = cleanSearchQuery(query);
  if (!cleaned || cleaned.length < 2) return { best: null, items: [] };

  const [dz, it] = await Promise.all([
    fetchDeezerMetadata(cleaned),
    fetchItunesMetadata(cleaned),
  ]);

  const all = [...dz, ...it];
  if (all.length === 0) return { best: null, items: [] };

  const qTokens = normalizeQuery(cleaned)
    .split(' ')
    .filter((w) => w.length >= 2);

  const scored = all
    .map((m) => {
      const comb = normalizeQuery(`${m.artist} ${m.title}`);
      const matched = qTokens.filter((t) => comb.includes(t)).length;
      const ratio = qTokens.length > 0 ? matched / qTokens.length : 0;
      const popBoost = m.popularity > 0 ? Math.min(20, Math.log10(m.popularity + 1) * 3) : 0;
      return { m, score: ratio * 100 + popBoost };
    })
    .sort((a, b) => b.score - a.score);

  return {
    best: scored[0] && scored[0].score >= 50 ? scored[0].m : null,
    items: scored.map((s) => s.m),
  };
}
