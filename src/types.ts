export interface Env {
  DB: D1Database;
  BOT_TOKEN: string;
  WEBHOOK_SECRET?: string;
  ADMIN_IDS?: string;
  REQUIRED_CHANNEL?: string;
  REQUIRED_CHANNEL_URL?: string;
  BOT_NAME?: string;
  CUSTOM_AUDIO_API_URL?: string;
}

// =========================
// Telegram Bot API 9.4+ Types
// =========================

export type ButtonStyle = 'primary' | 'success' | 'danger';

export interface InlineKeyboardButton {
  text: string;
  url?: string;
  callback_data?: string;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
  icon_custom_emoji_id?: string;
  style?: ButtonStyle;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
}

export interface TgChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TgAudio {
  file_id: string;
  file_unique_id: string;
  duration: number;
  performer?: string;
  title?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TgPhotoSize {
  file_id: string;
  file_unique_id: string;
  width: number;
  height: number;
  file_size?: number;
}

export interface TgMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TgUser;
  sender_chat?: TgChat;
  author_signature?: string;
  is_automatic_forward?: boolean;
  date: number;
  chat: TgChat;
  text?: string;
  caption?: string;
  audio?: TgAudio;
  photo?: TgPhotoSize[];
  reply_to_message?: TgMessage;
  entities?: Array<{
    type: string;
    offset: number;
    length: number;
    url?: string;
  }>;
}

export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  message?: TgMessage;
  inline_message_id?: string;
  chat_instance?: string;
  data?: string;
}

export interface TgInlineQuery {
  id: string;
  from: TgUser;
  query: string;
  offset: string;
  chat_type?: string;
}

export interface TgChatMember {
  status: 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked';
  user: TgUser;
  is_member?: boolean;
  can_manage_chat?: boolean;
}

export interface TgChatMemberUpdated {
  chat: TgChat;
  from: TgUser;
  date: number;
  old_chat_member: TgChatMember;
  new_chat_member: TgChatMember;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  edited_message?: TgMessage;
  callback_query?: TgCallbackQuery;
  inline_query?: TgInlineQuery;
  my_chat_member?: TgChatMemberUpdated;
}

export interface TgBotCommand {
  command: string;
  description: string;
}

export interface TgInlineQueryResultCachedAudio {
  type: 'audio';
  id: string;
  audio_file_id: string;
  caption?: string;
  parse_mode?: 'HTML';
  reply_markup?: InlineKeyboardMarkup;
}

export interface TgInlineQueryResultArticle {
  type: 'article';
  id: string;
  title: string;
  description?: string;
  thumbnail_url?: string;
  input_message_content: {
    message_text: string;
    parse_mode?: 'HTML';
    link_preview_options?: { is_disabled?: boolean };
  };
  reply_markup?: InlineKeyboardMarkup;
}

export type TgInlineQueryResult = TgInlineQueryResultCachedAudio | TgInlineQueryResultArticle;

// =========================
// Domain & Database Types
// =========================

export type DeliveryMode = 'instant' | 'picker';
export type CaptionStyle = 'rich' | 'compact' | 'minimal';
export type AudioQuality = 'auto' | 'hd' | 'sd';
export type ProviderId =
  | 'youtube'
  | 'skysound'
  | 'muzofond'
  | 'mp3xa'
  | 'muzmo'
  | 'drivemusic'
  | 'morsmusic'
  | 'soundcloud'
  | 'jiosaavn'
  | 'audius'
  | 'hitmotop'
  | 'custom';

export interface BotSettings {
  forceSubEnabled: boolean;
  forceSubStrict: boolean;
  subCacheTtlSec: number;
  defaultGroupMode: DeliveryMode;
  defaultDmMode: DeliveryMode;
  defaultCaptionStyle: CaptionStyle;
  premiumEmojiEnabled: boolean;
  lyricsEnabled: boolean;
  maintenanceMode: boolean;
  maintenanceMessage: string;
  rateLimitSeconds: number;
  footerText: string;
  enabledProviders: ProviderId[];
  customAudioApiUrl: string;
  autoDeleteSearching: boolean;
  maxResultsPerPage: number;
  allowKeywordTrigger: boolean;
}

export interface UserRecord {
  id: number;
  username: string | null;
  first_name: string;
  last_name: string | null;
  lang: string | null;
  is_banned: number;
  is_vip: number;
  is_admin: number;
  is_subscribed: number;
  sub_checked_at: number;
  sub_converted_at: number | null;
  downloads_count: number;
  searches_count: number;
  preferred_mode: DeliveryMode | null;
  preferred_quality: AudioQuality;
  caption_style: CaptionStyle | null;
  is_active_dm: number;
  first_seen_at: number;
  last_seen_at: number;
}

export interface ChatRecord {
  id: number;
  type: string;
  title: string;
  username: string | null;
  is_active: number;
  is_enabled: number;
  delivery_mode: DeliveryMode | null;
  caption_style: CaptionStyle | null;
  auto_delete_search: number;
  keyword_trigger: number;
  downloads_count: number;
  added_by: number | null;
  added_at: number;
  last_active_at: number;
}

export interface RequiredChannel {
  id: number;
  chat_id: string;
  title: string;
  invite_url: string;
  is_active: number;
  sort_order: number;
  added_at: number;
}

export interface TrackCacheRecord {
  cache_key: string;
  provider: string;
  external_id: string;
  title: string;
  artist: string;
  duration: number;
  quality: string;
  file_id: string;
  file_unique_id: string | null;
  file_size: number;
  cover_url: string | null;
  source_url: string | null;
  normalized_query: string;
  hits: number;
  created_at: number;
  last_used_at: number;
}

export interface FavoriteRecord {
  user_id: number;
  cache_key: string;
  title: string;
  artist: string;
  duration: number;
  file_id: string;
  created_at: number;
}

export interface PendingActionRecord {
  id: string;
  user_id: number;
  chat_id: number;
  reply_to_msg_id: number | null;
  action_type: 'track' | 'search' | 'pick';
  payload: string;
  created_at: number;
}

export interface AdminStateRecord {
  admin_id: number;
  state: string;
  data_json: string;
  updated_at: number;
}

export interface ErrorLogRecord {
  id: number;
  scope: string;
  message: string;
  details: string | null;
  created_at: number;
}

export interface BroadcastRecord {
  id: number;
  admin_id: number;
  target: 'users' | 'chats' | 'all';
  status: string;
  total_count: number;
  sent_count: number;
  failed_count: number;
  created_at: number;
  finished_at: number | null;
}

export interface StatsSummary {
  totalUsers: number;
  activeDmUsers: number;
  users24h: number;
  users7d: number;
  bannedUsers: number;
  vipUsers: number;
  totalChats: number;
  activeChats: number;
  totalDownloads: number;
  downloads24h: number;
  downloads7d: number;
  cachedTracks: number;
  cacheHits: number;
  cacheHitRate: number;
  subConversions: number;
  subConversions24h: number;
  activeChannels: number;
  recentErrors24h: number;
}
