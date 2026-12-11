import { ALL_PROVIDERS, DEFAULT_BOT_SETTINGS, nowSec } from '../config';
import type {
  BotSettings,
  CaptionStyle,
  DeliveryMode,
  Env,
  ProviderId,
} from '../types';

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  return raw === '1' || raw === 'true';
}

function parseIntSafe(raw: string | undefined, fallback: number, min = 0, max = 86400): number {
  if (raw === undefined) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseMode(raw: string | undefined, fallback: DeliveryMode): DeliveryMode {
  return raw === 'instant' || raw === 'picker' ? raw : fallback;
}

function parseCaptionStyle(raw: string | undefined, fallback: CaptionStyle): CaptionStyle {
  return raw === 'rich' || raw === 'compact' || raw === 'minimal' ? raw : fallback;
}

function parseProviders(raw: string | undefined, fallback: ProviderId[]): ProviderId[] {
  if (!raw) return [...fallback];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const valid = parsed.filter((p): p is ProviderId =>
        typeof p === 'string' && (ALL_PROVIDERS as string[]).includes(p)
      );
      if (valid.length > 0) return valid;
    }
  } catch {
    // ignore malformed json
  }
  return [...fallback];
}

export async function getBotSettings(env: Env): Promise<BotSettings> {
  const rows = await env.DB.prepare(`SELECT key, value FROM settings`).all<{
    key: string;
    value: string;
  }>();

  const map = new Map<string, string>();
  for (const row of rows.results) {
    map.set(row.key, row.value);
  }

  const d = DEFAULT_BOT_SETTINGS;
  return {
    forceSubEnabled: parseBool(map.get('forceSubEnabled'), d.forceSubEnabled),
    forceSubStrict: parseBool(map.get('forceSubStrict'), d.forceSubStrict),
    subCacheTtlSec: parseIntSafe(map.get('subCacheTtlSec'), d.subCacheTtlSec, 0, 86400),
    defaultGroupMode: parseMode(map.get('defaultGroupMode'), d.defaultGroupMode),
    defaultDmMode: parseMode(map.get('defaultDmMode'), d.defaultDmMode),
    defaultCaptionStyle: parseCaptionStyle(
      map.get('defaultCaptionStyle'),
      d.defaultCaptionStyle
    ),
    premiumEmojiEnabled: parseBool(map.get('premiumEmojiEnabled'), d.premiumEmojiEnabled),
    lyricsEnabled: parseBool(map.get('lyricsEnabled'), d.lyricsEnabled),
    maintenanceMode: parseBool(map.get('maintenanceMode'), d.maintenanceMode),
    maintenanceMessage: map.get('maintenanceMessage') ?? d.maintenanceMessage,
    rateLimitSeconds: parseIntSafe(map.get('rateLimitSeconds'), d.rateLimitSeconds, 0, 120),
    footerText: map.get('footerText') ?? d.footerText,
    enabledProviders: parseProviders(map.get('enabledProviders'), d.enabledProviders),
    customAudioApiUrl: map.get('customAudioApiUrl') ?? env.CUSTOM_AUDIO_API_URL ?? d.customAudioApiUrl,
    autoDeleteSearching: parseBool(map.get('autoDeleteSearching'), d.autoDeleteSearching),
    maxResultsPerPage: parseIntSafe(map.get('maxResultsPerPage'), d.maxResultsPerPage, 4, 10),
    allowKeywordTrigger: parseBool(map.get('allowKeywordTrigger'), d.allowKeywordTrigger),
  };
}

export async function setBotSetting<K extends keyof BotSettings>(
  db: D1Database,
  key: K,
  value: BotSettings[K]
): Promise<void> {
  const serialized =
    typeof value === 'boolean'
      ? value
        ? '1'
        : '0'
      : typeof value === 'number'
        ? String(value)
        : Array.isArray(value)
          ? JSON.stringify(value)
          : String(value);

  await db
    .prepare(
      `INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)`
    )
    .bind(key, serialized, nowSec())
    .run();
}
