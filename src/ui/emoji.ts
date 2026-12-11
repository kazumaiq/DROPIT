import type { ButtonStyle, InlineKeyboardButton } from '../types';

export interface PremiumEmojiDef {
  readonly id: string;
  readonly fallback: string;
}

/**
 * Curated Telegram Premium Custom Emoji catalog using the exact IDs supplied by @kazumaiq.
 * Every entry pairs its verified custom emoji ID with a valid Unicode fallback emoji
 * required by Telegram Bot API HTML `<tg-emoji>` tags.
 */
export const EMOJI = {
  // Brand & Core
  TELEGRAM: { id: '6028346797368283073', fallback: '✈️' },
  TELEGRAM_ICON: { id: '5927118708873892465', fallback: '✈️' },
  BOT: { id: '6030400221232501136', fallback: '🤖' },
  DIAMOND_SPARKLE: { id: '5836907383292436018', fallback: '💎' },
  CRYSTAL: { id: '6007983438294949171', fallback: '💎' },
  SPARKLES: { id: '5890925363067886150', fallback: '✨' },
  NEW_BADGE: { id: '5895669571058142797', fallback: '🆕' },
  CROWN: { id: '5805553606635559688', fallback: '👑' },

  // Music & Playback
  MUSIC: { id: '5938473438468378529', fallback: '🎶' },
  DOWNLOAD_MUSIC: { id: '6037364759811068375', fallback: '🎶' },
  ADD_MUSIC: { id: '6037460610596212193', fallback: '🎶' },
  AUDIOWAVE: { id: '6044117517847236354', fallback: '🎙' },
  WAVE: { id: '6048407885233263063', fallback: '♾' },
  PLAY: { id: '5773626993010546707', fallback: '▶️' },
  PLAY_REPEAT: { id: '5850346984501680054', fallback: '▶️' },
  REPEAT: { id: '6030657343744644592', fallback: '🔁' },
  SOUND_ON: { id: '6039454987250044861', fallback: '🔊' },
  SOUND_MUTE: { id: '6039505337151655702', fallback: '🔇' },
  BROADCAST_WAVE: { id: '6048723247501938454', fallback: '🛜' },

  // Search, Actions & Navigation
  SEARCH: { id: '6032850693348399258', fallback: '🔎' },
  LOADING: { id: '5778226250149532337', fallback: '✨' },
  LOADING_2: { id: '5778647930038653243', fallback: '✨' },
  LIGHTNING: { id: '5884428842780594914', fallback: '⚡' },
  LIGHTNING_2: { id: '5920515922505765329', fallback: '⚡️' },
  BOOST: { id: '6028205772117118673', fallback: '⬆️' },
  DOWNLOAD: { id: '6039802767931871481', fallback: '⬇️' },
  DOWNLOAD_CIRCLE: { id: '6037157012242960559', fallback: '⬇️' },
  CLOUD_DOWNLOAD: { id: '6028115612163641653', fallback: '☁' },
  SAVE: { id: '6032745346390560408', fallback: '⬇️' },
  SHARE: { id: '6039391078136681499', fallback: '📺' },
  LINK: { id: '6028171274939797252', fallback: '🔗' },
  LINK_SPARKLE: { id: '5769289093221454192', fallback: '🔗' },
  ADD_LINK: { id: '5778455936410588193', fallback: '🔗' },
  BACK: { id: '5960671702059848143', fallback: '⬅️' },
  FORWARD: { id: '6037622221625626773', fallback: '➡️' },
  LIST: { id: '5766994197705921104', fallback: '🗂' },
  QUOTE_TEXT: { id: '5895519358871932592', fallback: '📰' },
  DOC_LINES: { id: '6050643982646513651', fallback: '📄' },
  TRASH: { id: '6039522349517115015', fallback: '🗑' },
  EDIT: { id: '6039779802741739617', fallback: '✏️' },
  PLUS: { id: '5882207227997066107', fallback: '➕' },
  MORE: { id: '6032924188828767321', fallback: '➕' },
  LOGOUT: { id: '6035130900075777681', fallback: '🚪' },

  // Status, Gates & Security
  CHECK: { id: '5774022692642492953', fallback: '✅' },
  CHECK_ALL: { id: '6041919344995209164', fallback: '✅' },
  VERIFY: { id: '5938252440926163756', fallback: '✅' },
  CROSS: { id: '5774077015388852135', fallback: '❌' },
  WARNING: { id: '6030563507299160824', fallback: '❗️' },
  INFO: { id: '6028435952299413210', fallback: 'ℹ' },
  QUESTION: { id: '6030848053177486888', fallback: '❓' },
  LOCK_CLOSED: { id: '6037249452824072506', fallback: '🔒' },
  LOCK_OPEN: { id: '6037496202990194718', fallback: '🔓' },
  LOCK_STAR: { id: '5776227595708273495', fallback: '🔒' },
  SHIELD_CHECK: { id: '6030445631921721471', fallback: '🛡' },
  SHIELD_WARN: { id: '6032636795387121097', fallback: '🛡' },
  SHIELD_POWER: { id: '6030537007350944596', fallback: '🛡' },

  // Bookmarks, Stars & Time
  STAR: { id: '6034923938486684992', fallback: '⭐️' },
  STAR_TG: { id: '6028338546736107668', fallback: '⭐️' },
  BOOKMARK: { id: '6030425896546996257', fallback: '⭐️' },
  BOOKMARK_REMOVE: { id: '6030680867280522811', fallback: '⭐️' },
  HEART: { id: '5938368005611195877', fallback: '❤️' },
  CLOCK: { id: '5983150113483134607', fallback: '⏰️' },
  RECENT: { id: '5775896410780079073', fallback: '🕓' },
  TIMER: { id: '6037268453759389862', fallback: '⏲️' },
  SPEEDOMETER: { id: '6030537810509828330', fallback: '⏲' },

  // Settings & Quality
  SETTINGS: { id: '6032742198179532882', fallback: '⚙' },
  SETTINGS_IOS: { id: '5904258298764334001', fallback: '⚙️' },
  SLIDERS: { id: '5771449289972650710', fallback: '🎛' },
  SWITCHES: { id: '5776424837786374634', fallback: '🎛' },
  QUALITY_AUTO: { id: '5850332476102153487', fallback: '⚙️' },
  QUALITY_HD: { id: '5850392884817172292', fallback: '⚙️' },
  QUALITY_SD: { id: '5850224242926295392', fallback: '⚙️' },
  COMMANDS: { id: '5962952497197748583', fallback: '🔧' },
  CODE: { id: '5940433880585605708', fallback: '🔨' },

  // Users, Chats & Channels
  USERS: { id: '6032609071373226027', fallback: '👥' },
  GROUP: { id: '6032594876506312598', fallback: '👥' },
  ADD_PEOPLE: { id: '6033125983572201397', fallback: '👥' },
  PROFILE: { id: '6035084557378654059', fallback: '👤' },
  PROFILE_ONLINE: { id: '6032994772321309200', fallback: '👤' },
  USER_BAN: { id: '5893192487324880883', fallback: '👤' },
  USER_OK: { id: '5891207662678317861', fallback: '👤' },
  CHAT_OPEN: { id: '5843918217323484232', fallback: '💬' },
  CHATS: { id: '6037421444789440735', fallback: '💬' },
  MESSAGE: { id: '6030784887093464891', fallback: '💬' },
  MEGAPHONE: { id: '6021418126061605425', fallback: '📢' },
  MEGAPHONE_PLUS: { id: '6039450962865688331', fallback: '📣' },
  MEGAPHONE_LOUD: { id: '6039422865189638057', fallback: '📣' },

  // Analytics & System
  CHART_UP: { id: '5938539885907415367', fallback: '📈' },
  ANALYTICS: { id: '5935913431801532272', fallback: '📈' },
  STATS: { id: '5936143551854285132', fallback: '📊' },
  GLOBE: { id: '5776233299424843260', fallback: '🌐' },
  FOLDER: { id: '6039630677182254664', fallback: '📂' },
  ARCHIVE: { id: '6041730074376410123', fallback: '📥' },
  EYE: { id: '6037397706505195857', fallback: '👁' },
  BELL: { id: '6039486778597970865', fallback: '🔔' },
  PIN: { id: '6043896193887506430', fallback: '📌' },
  MAGIC_WAND: { id: '6021792097454002931', fallback: '🪄' },
  TAG: { id: '5886285355279193209', fallback: '🏷' },
  HASHTAG_TREND: { id: '5891104106721844396', fallback: '#️⃣' },
  CELEBRATE: { id: '6041731551845159060', fallback: '🎉' },
} as const satisfies Record<string, PremiumEmojiDef>;

export type EmojiKey = keyof typeof EMOJI;

/**
 * Renders a Telegram HTML custom emoji tag or plain fallback emoji when disabled.
 */
export function em(key: EmojiKey, premiumEnabled = true): string {
  const def = EMOJI[key];
  if (!premiumEnabled) {
    return def.fallback;
  }
  return `<tg-emoji emoji-id="${def.id}">${def.fallback}</tg-emoji>`;
}

/**
 * Strips `<tg-emoji ...>X</tg-emoji>` tags down to their inner Unicode fallback `X`.
 */
export function stripCustomEmojiHtml(html: string): string {
  return html.replace(/<tg-emoji\s+emoji-id="[^"]+">([^<]*)<\/tg-emoji>/g, '$1');
}

export interface StyledButtonOptions {
  text: string;
  emoji?: EmojiKey;
  premiumEnabled?: boolean;
  style?: ButtonStyle;
  url?: string;
  callback_data?: string;
  switch_inline_query?: string;
  switch_inline_query_current_chat?: string;
}

/**
 * Builds an InlineKeyboardButton leveraging Telegram Bot API 9.4+ `icon_custom_emoji_id`
 * and `style` (`primary` | `success` | `danger`), cleanly falling back to text emoji when disabled.
 */
export function makeBtn(opts: StyledButtonOptions): InlineKeyboardButton {
  const premium = opts.premiumEnabled ?? true;
  const def = opts.emoji ? EMOJI[opts.emoji] : undefined;

  const button: InlineKeyboardButton = {
    text: def && !premium ? `${def.fallback} ${opts.text}` : opts.text,
  };

  if (def && premium) {
    button.icon_custom_emoji_id = def.id;
  }
  if (opts.style) {
    button.style = opts.style;
  }
  if (opts.url !== undefined) button.url = opts.url;
  if (opts.callback_data !== undefined) button.callback_data = opts.callback_data;
  if (opts.switch_inline_query !== undefined) button.switch_inline_query = opts.switch_inline_query;
  if (opts.switch_inline_query_current_chat !== undefined) {
    button.switch_inline_query_current_chat = opts.switch_inline_query_current_chat;
  }

  return button;
}

/**
 * Strips custom emoji icons and button styles from an inline keyboard (used for automatic retry fallback).
 */
export function stripKeyboardPremium(keyboard: InlineKeyboardButton[][]): InlineKeyboardButton[][] {
  const idToFallback = new Map<string, string>();
  for (const def of Object.values(EMOJI)) {
    idToFallback.set(def.id, def.fallback);
  }

  return keyboard.map((row) =>
    row.map((btn) => {
      const clone: InlineKeyboardButton = { ...btn };
      if (clone.icon_custom_emoji_id) {
        const fb = idToFallback.get(clone.icon_custom_emoji_id);
        delete clone.icon_custom_emoji_id;
        if (fb && !clone.text.startsWith(fb)) {
          clone.text = `${fb} ${clone.text}`;
        }
      }
      delete clone.style;
      return clone;
    })
  );
}
