import type { BotSettings, Env, ProviderId } from './types';

export const OWNER_ADMIN_ID = 881379104;
export const DEFAULT_CHANNEL_ID = '@kazumaiqq';
export const DEFAULT_CHANNEL_URL = 'https://t.me/kazumaiqq';
export const DEFAULT_CHANNEL_TITLE = 'KAZUMAIQ';
export const DEFAULT_BOT_NAME = 'DROPIT';

export const ALL_PROVIDERS: ProviderId[] = [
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
  'jiosaavn',
  'custom',
];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  youtube: 'YouTube MP3',
  skysound: 'SkySound7',
  muzofond: 'Muzofond',
  drivemusic: 'DriveMusic',
  morsmusic: 'MorsMusic',
  mp3xa: 'MP3XA',
  muzmo: 'Muzmo',
  soundcloud: 'SoundCloud',
  audius: 'Audius',
  hitmotop: 'Hitmotop',
  jiosaavn: 'JioSaavn (M4A)',
  custom: 'Custom API',
};

export const MAX_AUDIO_BYTES = 24 * 1024 * 1024; // 24 MB safe ceiling for CF Workers memory
export const MAX_THUMB_BYTES = 190 * 1024; // Telegram audio thumbnail limit is 200 KB
export const SEARCH_SESSION_TTL_SEC = 60 * 60 * 6; // 6 hours
export const PENDING_ACTION_TTL_SEC = 60 * 30; // 30 minutes

export const DEFAULT_BOT_SETTINGS: BotSettings = {
  forceSubEnabled: true,
  forceSubStrict: true,
  subCacheTtlSec: 300,
  defaultGroupMode: 'instant',
  defaultDmMode: 'instant',
  defaultCaptionStyle: 'rich',
  premiumEmojiEnabled: true,
  lyricsEnabled: true,
  maintenanceMode: false,
  maintenanceMessage:
    'Бот временно на техническом обслуживании. Мы скоро вернёмся с обновлениями!',
  rateLimitSeconds: 2,
  footerText: '<a href="https://t.me/kazumaiqq">@kazumaiqq</a>',
  enabledProviders: [
    'skysound',
    'muzofond',
    'drivemusic',
    'morsmusic',
    'mp3xa',
    'muzmo',
    'soundcloud',
    'audius',
    'youtube',
  ],
  customAudioApiUrl: 'https://dropitkaz.vercel.app',
  autoDeleteSearching: true,
  maxResultsPerPage: 8,
  allowKeywordTrigger: true,
};

export function getEnvAdminIds(env: Env): Set<number> {
  const ids = new Set<number>([OWNER_ADMIN_ID]);
  if (env.ADMIN_IDS) {
    for (const part of env.ADMIN_IDS.split(',')) {
      const parsed = Number.parseInt(part.trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        ids.add(parsed);
      }
    }
  }
  return ids;
}

export function getBotName(env: Env): string {
  return (env.BOT_NAME || DEFAULT_BOT_NAME).trim() || DEFAULT_BOT_NAME;
}

export function getDefaultChannelConfig(env: Env): {
  chatId: string;
  url: string;
  title: string;
} {
  const rawChannel = (env.REQUIRED_CHANNEL || DEFAULT_CHANNEL_ID).trim();
  const chatId = rawChannel.startsWith('@') || rawChannel.startsWith('-100')
    ? rawChannel
    : `@${rawChannel.replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '')}`;
  const url =
    (env.REQUIRED_CHANNEL_URL || '').trim() ||
    (chatId.startsWith('@') ? `https://t.me/${chatId.slice(1)}` : DEFAULT_CHANNEL_URL);
  const title = chatId.startsWith('@') ? chatId.slice(1).toUpperCase() : DEFAULT_CHANNEL_TITLE;
  return { chatId, url, title };
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}
