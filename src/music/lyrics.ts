import { fetchWithTimeout } from './types';

interface LrcLibItem {
  id: number;
  trackName?: string;
  artistName?: string;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

function stripLrcTimestamps(synced: string): string {
  return synced
    .split('\n')
    .map((line) => line.replace(/^\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]\s*/g, '').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

/**
 * Fetches song lyrics from the free, open LRCLIB API (no API key required).
 */
export async function fetchLyrics(artist: string, title: string): Promise<string | null> {
  const cleanTitle = title
    .replace(/\((?:slowed|sped up|reverb|official|audio|video|remix|feat\.?[^)]*)\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim();
  const query = `${artist} ${cleanTitle || title}`.trim();
  if (!query) return null;

  try {
    const url = `https://lrclib.net/api/search?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(
      url,
      {
        headers: {
          'user-agent': 'DROPIT-Telegram-Bot/1.0 (https://github.com/kazumaiq/DROPIT)',
          accept: 'application/json',
        },
      },
      4500
    );
    if (!res.ok) return null;
    const items = (await res.json()) as LrcLibItem[];
    if (!Array.isArray(items) || items.length === 0) return null;

    for (const item of items) {
      if (item.plainLyrics && item.plainLyrics.trim().length > 20) {
        return item.plainLyrics.trim();
      }
      if (item.syncedLyrics && item.syncedLyrics.trim().length > 20) {
        return stripLrcTimestamps(item.syncedLyrics);
      }
    }
    return null;
  } catch {
    return null;
  }
}
