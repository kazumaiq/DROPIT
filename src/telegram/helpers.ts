import type { TgUser } from '../types';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${ss}`;
  }
  return `${mins}:${ss}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('ru-RU').format(Math.floor(n || 0));
}

export function formatUserMention(user: Pick<TgUser, 'id' | 'first_name' | 'username'>): string {
  const name = escapeHtml(user.first_name || user.username || `ID ${user.id}`);
  if (user.id <= 0) {
    if (user.username) {
      return `<a href="https://t.me/${escapeHtml(user.username)}">${name}</a>`;
    }
    return `<b>${name}</b>`;
  }
  return `<a href="tg://user?id=${user.id}">${name}</a>`;
}

export function formatTimestamp(unixSec: number): string {
  if (!unixSec) return '—';
  const d = new Date(unixSec * 1000);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dd}.${mm}.${yyyy} ${hh}:${min} UTC`;
}

export function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function sanitizeFilename(name: string): string {
  return name
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 96) || 'track';
}

export interface ParsedTrackTrigger {
  kind: 'track' | 'search' | 'url';
  query: string;
}

const KEYWORD_TRACK_RE = /^(?:track|трек|т|music|музыка|drop|дроп|песня|song)(?:\s+|[:\-–—]\s*)(.+)$/is;
const KEYWORD_SEARCH_RE = /^(?:search|поиск|find|найти)(?:\s+|[:\-–—]\s*)(.+)$/is;
const DIRECT_MUSIC_URL_RE =
  /^https?:\/\/(?:(?:www|m|on)\.)?soundcloud\.com\/\S+$|^https?:\/\/(?:(?:www|m|music)\.)?youtube\.com\/(?:watch\?\S+|shorts\/\S+)|^https?:\/\/youtu\.be\/\S+$/i;

/**
 * Extracts a music search or instant-drop request from a chat message.
 * In groups, only explicit triggers (`track ...`, `трек ...`, `/track ...`, `/search ...`, `@bot ...`, YouTube/SoundCloud links) match.
 * In private chats (DM), any non-command plain text triggers an instant track search.
 */
export function parseTrackTrigger(
  rawText: string,
  options: {
    isPrivate: boolean;
    botUsername?: string;
    allowKeywordTrigger?: boolean;
  }
): ParsedTrackTrigger | null {
  const text = rawText.trim();
  if (!text) return null;

  // Direct SoundCloud or YouTube URL
  if (DIRECT_MUSIC_URL_RE.test(text)) {
    return { kind: 'url', query: text };
  }

  // Slash commands: /track, /t, /play, /music, /drop
  const cmdMatch = text.match(/^\/([a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?(?:\s+([\s\S]+))?$/);
  if (cmdMatch) {
    const cmd = cmdMatch[1].toLowerCase();
    const targetBot = cmdMatch[2]?.toLowerCase();
    const arg = (cmdMatch[3] || '').trim();

    if (targetBot && options.botUsername && targetBot !== options.botUsername.toLowerCase()) {
      return null;
    }

    if (['track', 't', 'play', 'music', 'drop'].includes(cmd) && arg) {
      return { kind: DIRECT_MUSIC_URL_RE.test(arg) ? 'url' : 'track', query: arg };
    }
    if (['search', 'find', 's'].includes(cmd) && arg) {
      return { kind: 'search', query: arg };
    }
    return null;
  }

  // @botusername <query> mention trigger in groups
  if (options.botUsername) {
    const mentionPrefix = `@${options.botUsername.toLowerCase()}`;
    if (text.toLowerCase().startsWith(mentionPrefix)) {
      const rest = text.slice(mentionPrefix.length).trim();
      if (rest) {
        return { kind: DIRECT_MUSIC_URL_RE.test(rest) ? 'url' : 'track', query: rest };
      }
    }
  }

  // Natural chat triggers: `track Kordhell`, `трек Ogryzek`, `поиск Mishashi sensei`
  if (options.allowKeywordTrigger !== false || options.isPrivate) {
    const searchMatch = text.match(KEYWORD_SEARCH_RE);
    if (searchMatch && searchMatch[1].trim().length >= 2) {
      return { kind: 'search', query: searchMatch[1].trim() };
    }

    const trackMatch = text.match(KEYWORD_TRACK_RE);
    if (trackMatch && trackMatch[1].trim().length >= 2) {
      const q = trackMatch[1].trim();
      return { kind: DIRECT_MUSIC_URL_RE.test(q) ? 'url' : 'track', query: q };
    }
  }

  // In DM, any plain text acts as a direct track request
  if (options.isPrivate && !text.startsWith('/') && text.length >= 2 && text.length <= 180) {
    return { kind: 'track', query: text };
  }

  return null;
}
