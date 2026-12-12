import { getDefaultChannelConfig, nowSec } from '../config';
import type { Env } from '../types';

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT NOT NULL DEFAULT '',
    last_name TEXT,
    lang TEXT,
    is_banned INTEGER NOT NULL DEFAULT 0,
    is_vip INTEGER NOT NULL DEFAULT 0,
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_subscribed INTEGER NOT NULL DEFAULT 0,
    sub_checked_at INTEGER NOT NULL DEFAULT 0,
    sub_converted_at INTEGER,
    downloads_count INTEGER NOT NULL DEFAULT 0,
    searches_count INTEGER NOT NULL DEFAULT 0,
    preferred_mode TEXT,
    preferred_quality TEXT NOT NULL DEFAULT 'auto',
    caption_style TEXT,
    is_active_dm INTEGER NOT NULL DEFAULT 0,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)`,
  `CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen_at)`,
  `CREATE INDEX IF NOT EXISTS idx_users_downloads ON users(downloads_count DESC)`,
  `CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    username TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    delivery_mode TEXT,
    caption_style TEXT,
    auto_delete_search INTEGER NOT NULL DEFAULT 1,
    keyword_trigger INTEGER NOT NULL DEFAULT 1,
    downloads_count INTEGER NOT NULL DEFAULT 0,
    added_by INTEGER,
    added_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_chats_active ON chats(is_active, last_active_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_chats_downloads ON chats(downloads_count DESC)`,
  `CREATE TABLE IF NOT EXISTS required_channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    invite_url TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS track_cache (
    cache_key TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    duration INTEGER NOT NULL DEFAULT 0,
    quality TEXT NOT NULL DEFAULT 'MP3',
    file_id TEXT NOT NULL,
    file_unique_id TEXT,
    file_size INTEGER NOT NULL DEFAULT 0,
    cover_url TEXT,
    source_url TEXT,
    normalized_query TEXT NOT NULL,
    hits INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_track_cache_query ON track_cache(normalized_query)`,
  `CREATE INDEX IF NOT EXISTS idx_track_cache_hits ON track_cache(hits DESC)`,
  `CREATE TABLE IF NOT EXISTS search_sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    chat_id INTEGER NOT NULL,
    query TEXT NOT NULL,
    results_json TEXT NOT NULL,
    page INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_search_sessions_created ON search_sessions(created_at)`,
  `CREATE TABLE IF NOT EXISTS pending_actions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    chat_id INTEGER NOT NULL,
    reply_to_msg_id INTEGER,
    action_type TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pending_actions_user ON pending_actions(user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS favorites (
    user_id INTEGER NOT NULL,
    cache_key TEXT NOT NULL,
    title TEXT NOT NULL,
    artist TEXT NOT NULL,
    duration INTEGER NOT NULL DEFAULT 0,
    file_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, cache_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS download_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    chat_id INTEGER NOT NULL,
    chat_type TEXT NOT NULL,
    query TEXT NOT NULL,
    track_title TEXT NOT NULL,
    track_artist TEXT NOT NULL,
    provider TEXT NOT NULL,
    from_cache INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_download_logs_created ON download_logs(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_download_logs_user ON download_logs(user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS admin_states (
    admin_id INTEGER PRIMARY KEY,
    state TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS kv_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS error_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs(created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS broadcasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    target TEXT NOT NULL,
    status TEXT NOT NULL,
    total_count INTEGER NOT NULL DEFAULT 0,
    sent_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS ephemeral_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'picker',
    delete_at INTEGER NOT NULL,
    UNIQUE(chat_id, message_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ephemeral_delete_at ON ephemeral_messages(delete_at)`,
];

let bootstrapped = false;

export function resetSchemaBootstrapCache(): void {
  bootstrapped = false;
}

/**
 * Automatically bootstraps the D1 SQLite schema on first cold start
 * and seeds the default mandatory channel (@kazumaiqq) if none exist yet.
 */
export async function ensureSchema(env: Env): Promise<void> {
  if (bootstrapped) return;

  const statements = SCHEMA_STATEMENTS.map((sql) => env.DB.prepare(sql));
  await env.DB.batch(statements);

  // Seed default required channel only once (tracked via settings marker so admin can delete it permanently if desired)
  const seeded = await env.DB.prepare(
    `SELECT value FROM settings WHERE key = '_default_channel_seeded'`
  ).first<{ value: string }>();

  if (!seeded) {
    const channel = getDefaultChannelConfig(env);
    const ts = nowSec();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT OR IGNORE INTO required_channels (chat_id, title, invite_url, is_active, sort_order, added_at)
         VALUES (?, ?, ?, 1, 0, ?)`
      ).bind(channel.chatId, channel.title, channel.url, ts),
      env.DB.prepare(
        `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('_default_channel_seeded', '1', ?)`
      ).bind(ts),
    ]);
  }

  // One-time v3 upgrade: purge any poisoned pre-relevance-gate cache rows and upgrade old v1 provider lists
  const migratedV3 = await env.DB.prepare(
    `SELECT value FROM settings WHERE key = '_migrated_mp3_v3'`
  ).first<{ value: string }>();

  if (!migratedV3) {
    const ts = nowSec();
    const savedProviders = await env.DB.prepare(
      `SELECT value FROM settings WHERE key = 'enabledProviders'`
    ).first<{ value: string }>();

    const ops: D1PreparedStatement[] = [
      env.DB.prepare(`DELETE FROM track_cache`),
      env.DB.prepare(
        `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('_migrated_mp3_v3', '1', ?)`
      ).bind(ts),
    ];

    // If an old v1 provider list was saved before YouTube/SkySound/Muzofond/DriveMusic existed, reset to new defaults
    if (savedProviders?.value && !savedProviders.value.includes('youtube')) {
      ops.push(env.DB.prepare(`DELETE FROM settings WHERE key = 'enabledProviders'`));
    }

    await env.DB.batch(ops);
  }

  bootstrapped = true;
}
