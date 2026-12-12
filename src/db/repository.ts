import { getEnvAdminIds, nowSec, PENDING_ACTION_TTL_SEC, SEARCH_SESSION_TTL_SEC } from '../config';
import type {
  AdminStateRecord,
  AudioQuality,
  BroadcastRecord,
  CaptionStyle,
  ChatRecord,
  DeliveryMode,
  Env,
  ErrorLogRecord,
  FavoriteRecord,
  PendingActionRecord,
  RequiredChannel,
  StatsSummary,
  TgChat,
  TgUser,
  TrackCacheRecord,
  UserRecord,
} from '../types';

const STYLIZED_CHAR_MAP: Record<string, string> = {
  ø: 'o',
  ö: 'o',
  ó: 'o',
  ò: 'o',
  ô: 'o',
  õ: 'o',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ё: 'е',
};

export function normalizeQuery(input: string): string {
  return input
    .toLowerCase()
    // Preserve stylised symbols inside words (FRØZENF!RE -> frozenfire, A$AP -> asap, K3Y -> key)
    .replace(/(?<=\p{L})!(?=\p{L})/gu, 'i')
    .replace(/(?<=\p{L})\$(?=\p{L})/gu, 's')
    .replace(/[øöóòôõłđðþßæœё]/g, (ch) => STYLIZED_CHAR_MAP[ch] ?? ch)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2010-\u2015\-–—_]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function generateShortId(length = 8): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

export class Repository {
  constructor(
    private readonly db: D1Database,
    private readonly env: Env
  ) {}

  // ====================
  // Users
  // ====================

  async upsertUser(user: TgUser, isPrivateChat: boolean): Promise<UserRecord> {
    const ts = nowSec();
    const envAdmins = getEnvAdminIds(this.env);
    const initialAdmin = envAdmins.has(user.id) ? 1 : 0;

    await this.db
      .prepare(
        `INSERT INTO users (
           id, username, first_name, last_name, lang, is_admin, is_active_dm, first_seen_at, last_seen_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           username = excluded.username,
           first_name = excluded.first_name,
           last_name = excluded.last_name,
           lang = COALESCE(excluded.lang, users.lang),
           is_admin = CASE WHEN excluded.is_admin = 1 THEN 1 ELSE users.is_admin END,
           is_active_dm = CASE WHEN excluded.is_active_dm = 1 THEN 1 ELSE users.is_active_dm END,
           last_seen_at = excluded.last_seen_at`
      )
      .bind(
        user.id,
        user.username ?? null,
        user.first_name || 'User',
        user.last_name ?? null,
        user.language_code ?? null,
        initialAdmin,
        isPrivateChat ? 1 : 0,
        ts,
        ts
      )
      .run();

    const record = await this.getUserById(user.id);
    if (!record) {
      throw new Error(`Failed to fetch user ${user.id} after upsert`);
    }
    return record;
  }

  async getUserById(userId: number): Promise<UserRecord | null> {
    return this.db
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .bind(userId)
      .first<UserRecord>();
  }

  async findUserByQuery(query: string): Promise<UserRecord | null> {
    const cleaned = query.trim().replace(/^@/, '');
    if (/^\d+$/.test(cleaned)) {
      return this.getUserById(Number.parseInt(cleaned, 10));
    }
    return this.db
      .prepare(`SELECT * FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1`)
      .bind(cleaned)
      .first<UserRecord>();
  }

  async isAdmin(userId: number): Promise<boolean> {
    if (getEnvAdminIds(this.env).has(userId)) return true;
    const row = await this.db
      .prepare(`SELECT is_admin FROM users WHERE id = ?`)
      .bind(userId)
      .first<{ is_admin: number }>();
    return row?.is_admin === 1;
  }

  async updateUserSubscription(userId: number, subscribed: boolean, convertedNow = false): Promise<void> {
    const ts = nowSec();
    await this.db
      .prepare(
        `UPDATE users
         SET is_subscribed = ?,
             sub_checked_at = ?,
             sub_converted_at = CASE
               WHEN ? = 1 AND sub_converted_at IS NULL THEN ?
               ELSE sub_converted_at
             END
         WHERE id = ?`
      )
      .bind(subscribed ? 1 : 0, ts, convertedNow ? 1 : 0, ts, userId)
      .run();
  }

  async setUserFlag(
    userId: number,
    field: 'is_banned' | 'is_vip' | 'is_admin' | 'is_active_dm',
    value: boolean
  ): Promise<void> {
    await this.db
      .prepare(`UPDATE users SET ${field} = ? WHERE id = ?`)
      .bind(value ? 1 : 0, userId)
      .run();
  }

  async updateUserPreferences(
    userId: number,
    patch: {
      preferred_mode?: DeliveryMode | null;
      preferred_quality?: AudioQuality;
      caption_style?: CaptionStyle | null;
    }
  ): Promise<void> {
    if (patch.preferred_mode !== undefined) {
      await this.db
        .prepare(`UPDATE users SET preferred_mode = ? WHERE id = ?`)
        .bind(patch.preferred_mode, userId)
        .run();
    }
    if (patch.preferred_quality !== undefined) {
      await this.db
        .prepare(`UPDATE users SET preferred_quality = ? WHERE id = ?`)
        .bind(patch.preferred_quality, userId)
        .run();
    }
    if (patch.caption_style !== undefined) {
      await this.db
        .prepare(`UPDATE users SET caption_style = ? WHERE id = ?`)
        .bind(patch.caption_style, userId)
        .run();
    }
  }

  async incrementUserSearch(userId: number): Promise<void> {
    await this.db
      .prepare(`UPDATE users SET searches_count = searches_count + 1, last_seen_at = ? WHERE id = ?`)
      .bind(nowSec(), userId)
      .run();
  }

  async listRecentUsers(limit = 10, offset = 0, onlyBanned = false): Promise<UserRecord[]> {
    const where = onlyBanned ? 'WHERE is_banned = 1' : '';
    const res = await this.db
      .prepare(`SELECT * FROM users ${where} ORDER BY last_seen_at DESC LIMIT ? OFFSET ?`)
      .bind(limit, offset)
      .all<UserRecord>();
    return res.results;
  }

  async listTopUsers(limit = 10): Promise<UserRecord[]> {
    const res = await this.db
      .prepare(`SELECT * FROM users ORDER BY downloads_count DESC, last_seen_at DESC LIMIT ?`)
      .bind(limit)
      .all<UserRecord>();
    return res.results;
  }

  async listActiveDmUserIds(): Promise<number[]> {
    const res = await this.db
      .prepare(`SELECT id FROM users WHERE is_active_dm = 1 AND is_banned = 0 ORDER BY last_seen_at DESC`)
      .all<{ id: number }>();
    return res.results.map((r) => r.id);
  }

  // ====================
  // Group Chats
  // ====================

  async upsertChat(chat: TgChat, addedBy?: number): Promise<ChatRecord | null> {
    if (chat.type === 'private') return null;
    const ts = nowSec();
    await this.db
      .prepare(
        `INSERT INTO chats (id, type, title, username, is_active, added_by, added_at, last_active_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           type = excluded.type,
           title = excluded.title,
           username = excluded.username,
           is_active = 1,
           last_active_at = excluded.last_active_at`
      )
      .bind(
        chat.id,
        chat.type,
        chat.title || `Chat ${chat.id}`,
        chat.username ?? null,
        addedBy ?? null,
        ts,
        ts
      )
      .run();

    return this.getChatById(chat.id);
  }

  async getChatById(chatId: number): Promise<ChatRecord | null> {
    return this.db
      .prepare(`SELECT * FROM chats WHERE id = ?`)
      .bind(chatId)
      .first<ChatRecord>();
  }

  async setChatActive(chatId: number, active: boolean): Promise<void> {
    await this.db
      .prepare(`UPDATE chats SET is_active = ?, last_active_at = ? WHERE id = ?`)
      .bind(active ? 1 : 0, nowSec(), chatId)
      .run();
  }

  async updateChatSettings(
    chatId: number,
    patch: {
      is_enabled?: boolean;
      delivery_mode?: DeliveryMode | null;
      caption_style?: CaptionStyle | null;
      auto_delete_search?: boolean;
      keyword_trigger?: boolean;
    }
  ): Promise<void> {
    if (patch.is_enabled !== undefined) {
      await this.db
        .prepare(`UPDATE chats SET is_enabled = ? WHERE id = ?`)
        .bind(patch.is_enabled ? 1 : 0, chatId)
        .run();
    }
    if (patch.delivery_mode !== undefined) {
      await this.db
        .prepare(`UPDATE chats SET delivery_mode = ? WHERE id = ?`)
        .bind(patch.delivery_mode, chatId)
        .run();
    }
    if (patch.caption_style !== undefined) {
      await this.db
        .prepare(`UPDATE chats SET caption_style = ? WHERE id = ?`)
        .bind(patch.caption_style, chatId)
        .run();
    }
    if (patch.auto_delete_search !== undefined) {
      await this.db
        .prepare(`UPDATE chats SET auto_delete_search = ? WHERE id = ?`)
        .bind(patch.auto_delete_search ? 1 : 0, chatId)
        .run();
    }
    if (patch.keyword_trigger !== undefined) {
      await this.db
        .prepare(`UPDATE chats SET keyword_trigger = ? WHERE id = ?`)
        .bind(patch.keyword_trigger ? 1 : 0, chatId)
        .run();
    }
  }

  async listChats(limit = 10, offset = 0): Promise<ChatRecord[]> {
    const res = await this.db
      .prepare(
        `SELECT * FROM chats ORDER BY is_active DESC, downloads_count DESC, last_active_at DESC LIMIT ? OFFSET ?`
      )
      .bind(limit, offset)
      .all<ChatRecord>();
    return res.results;
  }

  async countChats(): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COUNT(*) as c FROM chats`)
      .first<{ c: number }>();
    return row?.c ?? 0;
  }

  async listActiveGroupChatIds(): Promise<number[]> {
    const res = await this.db
      .prepare(`SELECT id FROM chats WHERE is_active = 1 AND is_enabled = 1 ORDER BY last_active_at DESC`)
      .all<{ id: number }>();
    return res.results.map((r) => r.id);
  }

  // ====================
  // Required Channels (Force Subscribe)
  // ====================

  async listRequiredChannels(onlyActive = false): Promise<RequiredChannel[]> {
    const where = onlyActive ? 'WHERE is_active = 1' : '';
    const res = await this.db
      .prepare(`SELECT * FROM required_channels ${where} ORDER BY sort_order ASC, id ASC`)
      .all<RequiredChannel>();
    return res.results;
  }

  async getRequiredChannelById(id: number): Promise<RequiredChannel | null> {
    return this.db
      .prepare(`SELECT * FROM required_channels WHERE id = ?`)
      .bind(id)
      .first<RequiredChannel>();
  }

  async addRequiredChannel(chatId: string, title: string, inviteUrl: string): Promise<RequiredChannel> {
    const ts = nowSec();
    await this.db
      .prepare(
        `INSERT INTO required_channels (chat_id, title, invite_url, is_active, sort_order, added_at)
         VALUES (?, ?, ?, 1, 0, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           title = excluded.title,
           invite_url = excluded.invite_url,
           is_active = 1`
      )
      .bind(chatId, title, inviteUrl, ts)
      .run();

    const row = await this.db
      .prepare(`SELECT * FROM required_channels WHERE chat_id = ?`)
      .bind(chatId)
      .first<RequiredChannel>();
    if (!row) throw new Error('Failed to save required channel');
    return row;
  }

  async toggleRequiredChannel(id: number): Promise<RequiredChannel | null> {
    await this.db
      .prepare(`UPDATE required_channels SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?`)
      .bind(id)
      .run();
    return this.getRequiredChannelById(id);
  }

  async deleteRequiredChannel(id: number): Promise<void> {
    await this.db.prepare(`DELETE FROM required_channels WHERE id = ?`).bind(id).run();
  }

  // ====================
  // Track Cache & Downloads
  // ====================

  async getCachedTrackByKey(cacheKey: string): Promise<TrackCacheRecord | null> {
    return this.db
      .prepare(`SELECT * FROM track_cache WHERE cache_key = ?`)
      .bind(cacheKey)
      .first<TrackCacheRecord>();
  }

  async findCachedTrackByQuery(query: string): Promise<TrackCacheRecord | null> {
    const norm = normalizeQuery(query);
    if (!norm) return null;
    return this.db
      .prepare(
        `SELECT * FROM track_cache
         WHERE normalized_query = ?
         ORDER BY hits DESC, last_used_at DESC
         LIMIT 1`
      )
      .bind(norm)
      .first<TrackCacheRecord>();
  }

  async searchCachedTracks(query: string, limit = 10): Promise<TrackCacheRecord[]> {
    const norm = normalizeQuery(query);
    if (!norm) {
      const res = await this.db
        .prepare(`SELECT * FROM track_cache ORDER BY hits DESC, last_used_at DESC LIMIT ?`)
        .bind(limit)
        .all<TrackCacheRecord>();
      return res.results;
    }
    const pattern = `%${norm}%`;
    const res = await this.db
      .prepare(
        `SELECT * FROM track_cache
         WHERE normalized_query LIKE ?
            OR LOWER(title) LIKE ?
            OR LOWER(artist) LIKE ?
         ORDER BY hits DESC, last_used_at DESC
         LIMIT ?`
      )
      .bind(pattern, pattern, pattern, limit)
      .all<TrackCacheRecord>();
    return res.results;
  }

  async saveCachedTrack(entry: {
    cacheKey: string;
    provider: string;
    externalId: string;
    title: string;
    artist: string;
    duration: number;
    quality: string;
    fileId: string;
    fileUniqueId?: string;
    fileSize?: number;
    coverUrl?: string | null;
    sourceUrl?: string | null;
    query: string;
  }): Promise<void> {
    const ts = nowSec();
    const norm = normalizeQuery(entry.query || `${entry.artist} ${entry.title}`);
    await this.db
      .prepare(
        `INSERT INTO track_cache (
           cache_key, provider, external_id, title, artist, duration, quality,
           file_id, file_unique_id, file_size, cover_url, source_url,
           normalized_query, hits, created_at, last_used_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           file_id = excluded.file_id,
           file_unique_id = COALESCE(excluded.file_unique_id, track_cache.file_unique_id),
           file_size = CASE WHEN excluded.file_size > 0 THEN excluded.file_size ELSE track_cache.file_size END,
           hits = track_cache.hits + 1,
           last_used_at = excluded.last_used_at`
      )
      .bind(
        entry.cacheKey,
        entry.provider,
        entry.externalId,
        entry.title,
        entry.artist,
        entry.duration,
        entry.quality,
        entry.fileId,
        entry.fileUniqueId ?? null,
        entry.fileSize ?? 0,
        entry.coverUrl ?? null,
        entry.sourceUrl ?? null,
        norm,
        ts,
        ts
      )
      .run();
  }

  async touchCachedTrack(cacheKey: string): Promise<void> {
    await this.db
      .prepare(`UPDATE track_cache SET hits = hits + 1, last_used_at = ? WHERE cache_key = ?`)
      .bind(nowSec(), cacheKey)
      .run();
  }

  async deleteCachedTrack(cacheKey: string): Promise<void> {
    await this.db.prepare(`DELETE FROM track_cache WHERE cache_key = ?`).bind(cacheKey).run();
  }

  async clearTrackCache(): Promise<number> {
    const res = await this.db.prepare(`DELETE FROM track_cache`).run();
    return res.meta.changes ?? 0;
  }

  async logDownload(data: {
    userId: number;
    chatId: number;
    chatType: string;
    query: string;
    title: string;
    artist: string;
    provider: string;
    fromCache: boolean;
  }): Promise<void> {
    const ts = nowSec();
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO download_logs (
             user_id, chat_id, chat_type, query, track_title, track_artist, provider, from_cache, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          data.userId,
          data.chatId,
          data.chatType,
          data.query,
          data.title,
          data.artist,
          data.provider,
          data.fromCache ? 1 : 0,
          ts
        ),
      this.db
        .prepare(`UPDATE users SET downloads_count = downloads_count + 1, last_seen_at = ? WHERE id = ?`)
        .bind(ts, data.userId),
    ];

    if (data.chatType !== 'private') {
      statements.push(
        this.db
          .prepare(`UPDATE chats SET downloads_count = downloads_count + 1, last_active_at = ? WHERE id = ?`)
          .bind(ts, data.chatId)
      );
    }

    await this.db.batch(statements);
  }

  async getUserHistory(userId: number, limit = 10): Promise<
    Array<{
      track_title: string;
      track_artist: string;
      provider: string;
      query: string;
      created_at: number;
    }>
  > {
    const res = await this.db
      .prepare(
        `SELECT track_title, track_artist, provider, query, created_at
         FROM download_logs
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .bind(userId, limit)
      .all<{
        track_title: string;
        track_artist: string;
        provider: string;
        query: string;
        created_at: number;
      }>();
    return res.results;
  }

  async getTopTracks(limit = 10): Promise<TrackCacheRecord[]> {
    const res = await this.db
      .prepare(`SELECT * FROM track_cache ORDER BY hits DESC, last_used_at DESC LIMIT ?`)
      .bind(limit)
      .all<TrackCacheRecord>();
    return res.results;
  }

  // ====================
  // Favorites
  // ====================

  async toggleFavorite(
    userId: number,
    track: {
      cacheKey: string;
      title: string;
      artist: string;
      duration: number;
      fileId: string;
    }
  ): Promise<boolean> {
    const existing = await this.db
      .prepare(`SELECT 1 as ok FROM favorites WHERE user_id = ? AND cache_key = ?`)
      .bind(userId, track.cacheKey)
      .first<{ ok: number }>();

    if (existing) {
      await this.db
        .prepare(`DELETE FROM favorites WHERE user_id = ? AND cache_key = ?`)
        .bind(userId, track.cacheKey)
        .run();
      return false;
    }

    await this.db
      .prepare(
        `INSERT OR REPLACE INTO favorites (user_id, cache_key, title, artist, duration, file_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(userId, track.cacheKey, track.title, track.artist, track.duration, track.fileId, nowSec())
      .run();
    return true;
  }

  async isFavorite(userId: number, cacheKey: string): Promise<boolean> {
    const row = await this.db
      .prepare(`SELECT 1 as ok FROM favorites WHERE user_id = ? AND cache_key = ?`)
      .bind(userId, cacheKey)
      .first<{ ok: number }>();
    return Boolean(row);
  }

  async listFavorites(userId: number, limit = 10, offset = 0): Promise<FavoriteRecord[]> {
    const res = await this.db
      .prepare(`SELECT * FROM favorites WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .bind(userId, limit, offset)
      .all<FavoriteRecord>();
    return res.results;
  }

  async countFavorites(userId: number): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COUNT(*) as c FROM favorites WHERE user_id = ?`)
      .bind(userId)
      .first<{ c: number }>();
    return row?.c ?? 0;
  }

  // ====================
  // Search Sessions & Pending Actions
  // ====================

  async createSearchSession(
    userId: number,
    chatId: number,
    query: string,
    results: unknown
  ): Promise<string> {
    const id = generateShortId(8);
    const ts = nowSec();
    await this.db
      .prepare(
        `INSERT INTO search_sessions (id, user_id, chat_id, query, results_json, page, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`
      )
      .bind(id, userId, chatId, query, JSON.stringify(results), ts)
      .run();

    // Opportunistic cleanup of expired sessions
    await this.db
      .prepare(`DELETE FROM search_sessions WHERE created_at < ?`)
      .bind(ts - SEARCH_SESSION_TTL_SEC)
      .run();

    return id;
  }

  async getSearchSession<T>(id: string): Promise<{
    id: string;
    user_id: number;
    chat_id: number;
    query: string;
    results: T[];
    page: number;
  } | null> {
    const row = await this.db
      .prepare(`SELECT * FROM search_sessions WHERE id = ?`)
      .bind(id)
      .first<{
        id: string;
        user_id: number;
        chat_id: number;
        query: string;
        results_json: string;
        page: number;
      }>();
    if (!row) return null;
    try {
      const results = JSON.parse(row.results_json) as T[];
      return {
        id: row.id,
        user_id: row.user_id,
        chat_id: row.chat_id,
        query: row.query,
        results,
        page: row.page,
      };
    } catch {
      return null;
    }
  }

  async createPendingAction(
    userId: number,
    chatId: number,
    replyToMsgId: number | null,
    actionType: 'track' | 'search' | 'pick',
    payload: string
  ): Promise<string> {
    const id = generateShortId(8);
    const ts = nowSec();
    await this.db
      .prepare(
        `INSERT INTO pending_actions (id, user_id, chat_id, reply_to_msg_id, action_type, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(id, userId, chatId, replyToMsgId, actionType, payload, ts)
      .run();

    await this.db
      .prepare(`DELETE FROM pending_actions WHERE created_at < ?`)
      .bind(ts - PENDING_ACTION_TTL_SEC)
      .run();

    return id;
  }

  async consumePendingAction(id: string): Promise<PendingActionRecord | null> {
    const row = await this.db
      .prepare(`SELECT * FROM pending_actions WHERE id = ?`)
      .bind(id)
      .first<PendingActionRecord>();
    if (!row) return null;
    await this.db.prepare(`DELETE FROM pending_actions WHERE id = ?`).bind(id).run();
    return row;
  }

  // ====================
  // KV Cache & Rate Limit
  // ====================

  async getKv(key: string): Promise<string | null> {
    const row = await this.db
      .prepare(`SELECT value, expires_at FROM kv_cache WHERE key = ?`)
      .bind(key)
      .first<{ value: string; expires_at: number }>();
    if (!row) return null;
    if (row.expires_at > 0 && row.expires_at < nowSec()) {
      await this.db.prepare(`DELETE FROM kv_cache WHERE key = ?`).bind(key).run();
      return null;
    }
    return row.value;
  }

  async setKv(key: string, value: string, ttlSec: number): Promise<void> {
    const expiresAt = ttlSec > 0 ? nowSec() + ttlSec : 0;
    await this.db
      .prepare(`INSERT OR REPLACE INTO kv_cache (key, value, expires_at) VALUES (?, ?, ?)`)
      .bind(key, value, expiresAt)
      .run();
  }

  async deleteKv(key: string): Promise<void> {
    await this.db.prepare(`DELETE FROM kv_cache WHERE key = ?`).bind(key).run();
  }

  async checkRateLimit(userId: number, cooldownSec: number): Promise<number> {
    if (cooldownSec <= 0) return 0;
    const key = `rl:${userId}`;
    const existing = await this.getKv(key);
    const now = nowSec();
    if (existing) {
      const unlockAt = Number.parseInt(existing, 10);
      if (Number.isFinite(unlockAt) && unlockAt > now) {
        return unlockAt - now;
      }
    }
    await this.setKv(key, String(now + cooldownSec), cooldownSec + 2);
    return 0;
  }

  // ====================
  // Admin FSM States & Broadcasts & Error Logs
  // ====================

  async getAdminState(adminId: number): Promise<AdminStateRecord | null> {
    return this.db
      .prepare(`SELECT * FROM admin_states WHERE admin_id = ?`)
      .bind(adminId)
      .first<AdminStateRecord>();
  }

  async setAdminState(adminId: number, state: string, data: Record<string, unknown> = {}): Promise<void> {
    await this.db
      .prepare(
        `INSERT OR REPLACE INTO admin_states (admin_id, state, data_json, updated_at)
         VALUES (?, ?, ?, ?)`
      )
      .bind(adminId, state, JSON.stringify(data), nowSec())
      .run();
  }

  async clearAdminState(adminId: number): Promise<void> {
    await this.db.prepare(`DELETE FROM admin_states WHERE admin_id = ?`).bind(adminId).run();
  }

  async logError(scope: string, message: string, details?: unknown): Promise<void> {
    try {
      const detailStr =
        details === undefined
          ? null
          : typeof details === 'string'
            ? details.slice(0, 1000)
            : JSON.stringify(details).slice(0, 1000);
      await this.db
        .prepare(
          `INSERT INTO error_logs (scope, message, details, created_at) VALUES (?, ?, ?, ?)`
        )
        .bind(scope, message.slice(0, 500), detailStr, nowSec())
        .run();

      // Keep error log table bounded to last 250 entries
      await this.db
        .prepare(
          `DELETE FROM error_logs WHERE id NOT IN (SELECT id FROM error_logs ORDER BY id DESC LIMIT 250)`
        )
        .run();
    } catch {
      // Never throw from error logging
    }
  }

  async listRecentErrors(limit = 10): Promise<ErrorLogRecord[]> {
    const res = await this.db
      .prepare(`SELECT * FROM error_logs ORDER BY id DESC LIMIT ?`)
      .bind(limit)
      .all<ErrorLogRecord>();
    return res.results;
  }

  async clearErrorLogs(): Promise<void> {
    await this.db.prepare(`DELETE FROM error_logs`).run();
  }

  async createBroadcast(
    adminId: number,
    target: 'users' | 'chats' | 'all',
    totalCount: number
  ): Promise<number> {
    const res = await this.db
      .prepare(
        `INSERT INTO broadcasts (admin_id, target, status, total_count, created_at)
         VALUES (?, ?, 'running', ?, ?)`
      )
      .bind(adminId, target, totalCount, nowSec())
      .run();
    return Number(res.meta.last_row_id ?? 0);
  }

  async finishBroadcast(
    id: number,
    sentCount: number,
    failedCount: number,
    status = 'completed'
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE broadcasts SET status = ?, sent_count = ?, failed_count = ?, finished_at = ? WHERE id = ?`
      )
      .bind(status, sentCount, failedCount, nowSec(), id)
      .run();
  }

  async listRecentBroadcasts(limit = 5): Promise<BroadcastRecord[]> {
    const res = await this.db
      .prepare(`SELECT * FROM broadcasts ORDER BY id DESC LIMIT ?`)
      .bind(limit)
      .all<BroadcastRecord>();
    return res.results;
  }

  // ====================
  // Analytics Summary
  // ====================

  async getStatsSummary(): Promise<StatsSummary> {
    const now = nowSec();
    const dayAgo = now - 86400;
    const weekAgo = now - 86400 * 7;

    const [
      userStats,
      chatStats,
      dlStats,
      cacheStats,
      chStats,
      errStats,
    ] = await Promise.all([
      this.db
        .prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN is_active_dm = 1 THEN 1 ELSE 0 END) AS active_dm,
             SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END) AS active_24h,
             SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END) AS active_7d,
             SUM(CASE WHEN is_banned = 1 THEN 1 ELSE 0 END) AS banned,
             SUM(CASE WHEN is_vip = 1 THEN 1 ELSE 0 END) AS vip,
             SUM(CASE WHEN sub_converted_at IS NOT NULL THEN 1 ELSE 0 END) AS sub_conv,
             SUM(CASE WHEN sub_converted_at >= ? THEN 1 ELSE 0 END) AS sub_conv_24h
           FROM users`
        )
        .bind(dayAgo, weekAgo, dayAgo)
        .first<{
          total: number;
          active_dm: number;
          active_24h: number;
          active_7d: number;
          banned: number;
          vip: number;
          sub_conv: number;
          sub_conv_24h: number;
        }>(),
      this.db
        .prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN is_active = 1 AND is_enabled = 1 THEN 1 ELSE 0 END) AS active
           FROM chats`
        )
        .first<{ total: number; active: number }>(),
      this.db
        .prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS dl_24h,
             SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS dl_7d,
             SUM(CASE WHEN from_cache = 1 THEN 1 ELSE 0 END) AS cache_hits
           FROM download_logs`
        )
        .bind(dayAgo, weekAgo)
        .first<{ total: number; dl_24h: number; dl_7d: number; cache_hits: number }>(),
      this.db
        .prepare(`SELECT COUNT(*) AS total FROM track_cache`)
        .first<{ total: number }>(),
      this.db
        .prepare(`SELECT COUNT(*) AS active FROM required_channels WHERE is_active = 1`)
        .first<{ active: number }>(),
      this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM error_logs WHERE created_at >= ?`)
        .bind(dayAgo)
        .first<{ cnt: number }>(),
    ]);

    const totalDownloads = dlStats?.total ?? 0;
    const cacheHits = dlStats?.cache_hits ?? 0;
    const cacheHitRate =
      totalDownloads > 0 ? Math.round((cacheHits / totalDownloads) * 100) : 0;

    return {
      totalUsers: userStats?.total ?? 0,
      activeDmUsers: userStats?.active_dm ?? 0,
      users24h: userStats?.active_24h ?? 0,
      users7d: userStats?.active_7d ?? 0,
      bannedUsers: userStats?.banned ?? 0,
      vipUsers: userStats?.vip ?? 0,
      totalChats: chatStats?.total ?? 0,
      activeChats: chatStats?.active ?? 0,
      totalDownloads,
      downloads24h: dlStats?.dl_24h ?? 0,
      downloads7d: dlStats?.dl_7d ?? 0,
      cachedTracks: cacheStats?.total ?? 0,
      cacheHits,
      cacheHitRate,
      subConversions: userStats?.sub_conv ?? 0,
      subConversions24h: userStats?.sub_conv_24h ?? 0,
      activeChannels: chStats?.active ?? 0,
      recentErrors24h: errStats?.cnt ?? 0,
    };
  }

  async getProviderBreakdown(): Promise<Array<{ provider: string; count: number }>> {
    const res = await this.db
      .prepare(
        `SELECT provider, COUNT(*) as count
         FROM download_logs
         GROUP BY provider
         ORDER BY count DESC`
      )
      .all<{ provider: string; count: number }>();
    return res.results;
  }

  // ====================
  // Ephemeral Auto-Delete Queue (1-minute cleanup for pickers & temp menus)
  // ====================

  async scheduleMessageDelete(
    chatId: number,
    messageId: number,
    ttlSec = 60,
    kind = 'picker'
  ): Promise<void> {
    const deleteAt = nowSec() + Math.max(5, ttlSec);
    await this.db
      .prepare(
        `INSERT INTO ephemeral_messages (chat_id, message_id, kind, delete_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(chat_id, message_id) DO UPDATE SET
           kind = excluded.kind,
           delete_at = excluded.delete_at`
      )
      .bind(chatId, messageId, kind, deleteAt)
      .run();
  }

  async cancelScheduledDelete(chatId: number, messageId: number): Promise<void> {
    await this.db
      .prepare(`DELETE FROM ephemeral_messages WHERE chat_id = ? AND message_id = ?`)
      .bind(chatId, messageId)
      .run();
  }

  async popPreviousEphemeralByKind(
    chatId: number,
    kind: string,
    excludeMessageId?: number
  ): Promise<Array<{ chat_id: number; message_id: number }>> {
    const res = excludeMessageId
      ? await this.db
          .prepare(
            `SELECT chat_id, message_id FROM ephemeral_messages
             WHERE chat_id = ? AND kind = ? AND message_id != ?`
          )
          .bind(chatId, kind, excludeMessageId)
          .all<{ chat_id: number; message_id: number }>()
      : await this.db
          .prepare(
            `SELECT chat_id, message_id FROM ephemeral_messages
             WHERE chat_id = ? AND kind = ?`
          )
          .bind(chatId, kind)
          .all<{ chat_id: number; message_id: number }>();

    if (res.results.length > 0) {
      if (excludeMessageId) {
        await this.db
          .prepare(
            `DELETE FROM ephemeral_messages WHERE chat_id = ? AND kind = ? AND message_id != ?`
          )
          .bind(chatId, kind, excludeMessageId)
          .run();
      } else {
        await this.db
          .prepare(`DELETE FROM ephemeral_messages WHERE chat_id = ? AND kind = ?`)
          .bind(chatId, kind)
          .run();
      }
    }
    return res.results;
  }

  async popDueEphemeralMessages(
    limit = 30,
    chatId?: number
  ): Promise<Array<{ id: number; chat_id: number; message_id: number }>> {
    const now = nowSec();
    const res =
      chatId !== undefined
        ? await this.db
            .prepare(
              `SELECT id, chat_id, message_id FROM ephemeral_messages
               WHERE chat_id = ? AND delete_at <= ?
               ORDER BY delete_at ASC LIMIT ?`
            )
            .bind(chatId, now, limit)
            .all<{ id: number; chat_id: number; message_id: number }>()
        : await this.db
            .prepare(
              `SELECT id, chat_id, message_id FROM ephemeral_messages
               WHERE delete_at <= ?
               ORDER BY delete_at ASC LIMIT ?`
            )
            .bind(now, limit)
            .all<{ id: number; chat_id: number; message_id: number }>();

    if (res.results.length > 0) {
      const ids = res.results.map((r) => r.id);
      const placeholders = ids.map(() => '?').join(',');
      await this.db
        .prepare(`DELETE FROM ephemeral_messages WHERE id IN (${placeholders})`)
        .bind(...ids)
        .run();
    }

    return res.results;
  }
}
