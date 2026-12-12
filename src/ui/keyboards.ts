import type {
  BotSettings,
  ChatRecord,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  RequiredChannel,
  UserRecord,
} from '../types';
import { makeBtn } from './emoji';

export function buildAddToChatUrl(botUsername: string): string {
  return `https://t.me/${botUsername}?startgroup=true&admin=delete_messages+invite_users`;
}

export function buildAddToChatGuideKeyboard(
  botUsername: string | undefined,
  settings: BotSettings
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  const rows: InlineKeyboardButton[][] = [];
  if (botUsername) {
    rows.push([
      makeBtn({
        text: 'Добавить бота в чат (админом)',
        emoji: 'ADD_PEOPLE',
        premiumEnabled: p,
        style: 'primary',
        url: buildAddToChatUrl(botUsername),
      }),
    ]);
  }
  rows.push([
    makeBtn({
      text: 'Назад в меню',
      emoji: 'BACK',
      premiumEnabled: p,
      callback_data: 'u:home',
    }),
  ]);
  return { inline_keyboard: rows };
}

export function buildWelcomeKeyboard(
  botUsername: string | undefined,
  channelUrl: string,
  settings: BotSettings,
  isAdmin: boolean
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  const rows: InlineKeyboardButton[][] = [];

  if (botUsername) {
    rows.push([
      makeBtn({
        text: 'Добавить в чат (админом)',
        emoji: 'ADD_PEOPLE',
        premiumEnabled: p,
        style: 'primary',
        url: buildAddToChatUrl(botUsername),
      }),
    ]);
  }

  rows.push([
    makeBtn({
      text: 'Как добавить в чат',
      emoji: 'INFO',
      premiumEnabled: p,
      callback_data: 'u:add_guide',
    }),
  ]);

  rows.push([
    makeBtn({
      text: 'Топ треки',
      emoji: 'CHART_UP',
      premiumEnabled: p,
      callback_data: 'u:top',
    }),
    makeBtn({
      text: 'Избранное',
      emoji: 'BOOKMARK',
      premiumEnabled: p,
      callback_data: 'u:fav:0',
    }),
  ]);

  rows.push([
    makeBtn({
      text: 'История',
      emoji: 'RECENT',
      premiumEnabled: p,
      callback_data: 'u:hist',
    }),
    makeBtn({
      text: 'Профиль',
      emoji: 'PROFILE',
      premiumEnabled: p,
      callback_data: 'u:prof',
    }),
  ]);

  rows.push([
    makeBtn({
      text: 'Настройки',
      emoji: 'SETTINGS_IOS',
      premiumEnabled: p,
      callback_data: 'u:set',
    }),
    makeBtn({
      text: 'Помощь',
      emoji: 'QUESTION',
      premiumEnabled: p,
      callback_data: 'u:help',
    }),
  ]);

  rows.push([
    makeBtn({
      text: 'Наш Telegram-канал',
      emoji: 'TELEGRAM',
      premiumEnabled: p,
      url: channelUrl,
    }),
  ]);

  if (isAdmin) {
    rows.push([
      makeBtn({
        text: 'Админ-панель',
        emoji: 'CROWN',
        premiumEnabled: p,
        style: 'success',
        callback_data: 'adm:home',
      }),
    ]);
  }

  return { inline_keyboard: rows };
}

export function buildGroupWelcomeKeyboard(
  channelUrl: string,
  settings: BotSettings
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  return {
    inline_keyboard: [
      [
        makeBtn({
          text: 'Подписаться на канал',
          emoji: 'TELEGRAM',
          premiumEnabled: p,
          style: 'primary',
          url: channelUrl,
        }),
      ],
      [
        makeBtn({
          text: 'Топ треки',
          emoji: 'CHART_UP',
          premiumEnabled: p,
          callback_data: 'u:top',
        }),
        makeBtn({
          text: 'Справка',
          emoji: 'INFO',
          premiumEnabled: p,
          callback_data: 'u:help',
        }),
      ],
    ],
  };
}

export function buildSubGateKeyboard(
  channels: RequiredChannel[],
  pendingActionId: string,
  settings: BotSettings
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  const rows: InlineKeyboardButton[][] = [];

  for (const ch of channels) {
    rows.push([
      makeBtn({
        text: `Подписаться · ${ch.title}`,
        emoji: 'TELEGRAM',
        premiumEnabled: p,
        style: 'primary',
        url: ch.invite_url,
      }),
    ]);
  }

  rows.push([
    makeBtn({
      text: 'Проверить подписку',
      emoji: 'CHECK',
      premiumEnabled: p,
      style: 'success',
      callback_data: `sub:chk:${pendingActionId}`,
    }),
  ]);

  return { inline_keyboard: rows };
}

export function buildTrackActionsKeyboard(opts: {
  cacheKeyHash: string;
  sessionId?: string;
  shareQuery: string;
  isFavorite?: boolean;
  showLyrics: boolean;
  settings: BotSettings;
}): InlineKeyboardMarkup {
  const p = opts.settings.premiumEmojiEnabled;
  const row1: InlineKeyboardButton[] = [];

  if (opts.sessionId) {
    row1.push(
      makeBtn({
        text: 'Другие версии',
        emoji: 'REPEAT',
        premiumEnabled: p,
        callback_data: `s:open:${opts.sessionId}:0`,
      })
    );
  } else {
    row1.push(
      makeBtn({
        text: 'Другие версии',
        emoji: 'REPEAT',
        premiumEnabled: p,
        callback_data: `s:alt:${opts.cacheKeyHash}`,
      })
    );
  }

  row1.push(
    makeBtn({
      text: opts.isFavorite ? 'Сохранено' : 'В избранное',
      emoji: opts.isFavorite ? 'HEART' : 'BOOKMARK',
      premiumEnabled: p,
      style: opts.isFavorite ? 'success' : undefined,
      callback_data: `fav:t:${opts.cacheKeyHash}`,
    })
  );

  const row2: InlineKeyboardButton[] = [];
  if (opts.showLyrics && opts.settings.lyricsEnabled) {
    row2.push(
      makeBtn({
        text: 'Текст',
        emoji: 'QUOTE_TEXT',
        premiumEnabled: p,
        callback_data: `lyr:${opts.cacheKeyHash}`,
      })
    );
  }

  row2.push(
    makeBtn({
      text: 'Поделиться',
      emoji: 'SHARE',
      premiumEnabled: p,
      switch_inline_query: opts.shareQuery.slice(0, 64),
    })
  );

  const rows: InlineKeyboardButton[][] = [];
  if (row1.length > 0) rows.push(row1);
  if (row2.length > 0) rows.push(row2);
  return { inline_keyboard: rows };
}

export function buildSearchPickerKeyboard(
  sessionId: string,
  totalCount: number,
  page: number,
  perPage: number,
  settings: BotSettings
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const start = safePage * perPage;
  const end = Math.min(totalCount, start + perPage);

  const rows: InlineKeyboardButton[][] = [];
  let currentRow: InlineKeyboardButton[] = [];

  for (let i = start; i < end; i++) {
    currentRow.push({
      text: `${i + 1}`,
      callback_data: `s:pick:${sessionId}:${i}`,
    });
    if (currentRow.length === 4) {
      rows.push(currentRow);
      currentRow = [];
    }
  }
  if (currentRow.length > 0) {
    rows.push(currentRow);
  }

  const navRow: InlineKeyboardButton[] = [];
  if (safePage > 0) {
    navRow.push(
      makeBtn({
        text: 'Назад',
        emoji: 'BACK',
        premiumEnabled: p,
        callback_data: `s:page:${sessionId}:${safePage - 1}`,
      })
    );
  }

  navRow.push(
    makeBtn({
      text: 'Закрыть',
      emoji: 'CROSS',
      premiumEnabled: p,
      style: 'danger',
      callback_data: 'ui:close',
    })
  );

  if (safePage < totalPages - 1) {
    navRow.push(
      makeBtn({
        text: 'Далее',
        emoji: 'FORWARD',
        premiumEnabled: p,
        callback_data: `s:page:${sessionId}:${safePage + 1}`,
      })
    );
  }

  rows.push(navRow);
  return { inline_keyboard: rows };
}

export function buildQuickNumberKeyboard(
  prefix: string,
  count: number,
  settings: BotSettings,
  nav?: { page: number; totalPages: number; pagePrefix: string }
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  const rows: InlineKeyboardButton[][] = [];
  let row: InlineKeyboardButton[] = [];

  for (let i = 0; i < count; i++) {
    row.push({
      text: `${i + 1}`,
      callback_data: `${prefix}:${i}`,
    });
    if (row.length === 5) {
      rows.push(row);
      row = [];
    }
  }
  if (row.length > 0) rows.push(row);

  if (nav && nav.totalPages > 1) {
    const navRow: InlineKeyboardButton[] = [];
    if (nav.page > 0) {
      navRow.push(
        makeBtn({
          text: 'Назад',
          emoji: 'BACK',
          premiumEnabled: p,
          callback_data: `${nav.pagePrefix}:${nav.page - 1}`,
        })
      );
    }
    if (nav.page < nav.totalPages - 1) {
      navRow.push(
        makeBtn({
          text: 'Далее',
          emoji: 'FORWARD',
          premiumEnabled: p,
          callback_data: `${nav.pagePrefix}:${nav.page + 1}`,
        })
      );
    }
    if (navRow.length > 0) rows.push(navRow);
  }

  rows.push([
    makeBtn({
      text: 'В меню',
      emoji: 'BACK',
      premiumEnabled: p,
      callback_data: 'u:home',
    }),
  ]);

  return { inline_keyboard: rows };
}

export function buildUserSettingsKeyboard(
  user: UserRecord,
  settings: BotSettings
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  const mode = user.preferred_mode ?? settings.defaultDmMode;
  const cap = user.caption_style ?? settings.defaultCaptionStyle;

  return {
    inline_keyboard: [
      [
        makeBtn({
          text: `Режим: ${mode === 'instant' ? 'Мгновенный' : 'Список'}`,
          emoji: 'LIGHTNING',
          premiumEnabled: p,
          style: 'primary',
          callback_data: 'uset:mode',
        }),
      ],
      [
        makeBtn({
          text: `Качество: ${user.preferred_quality.toUpperCase()}`,
          emoji:
            user.preferred_quality === 'hd'
              ? 'QUALITY_HD'
              : user.preferred_quality === 'sd'
                ? 'QUALITY_SD'
                : 'QUALITY_AUTO',
          premiumEnabled: p,
          callback_data: 'uset:qual',
        }),
      ],
      [
        makeBtn({
          text: `Подпись: ${cap === 'rich' ? 'Карточка' : cap === 'compact' ? 'Компакт' : 'Минимал'}`,
          emoji: 'QUOTE_TEXT',
          premiumEnabled: p,
          callback_data: 'uset:cap',
        }),
      ],
      [
        makeBtn({
          text: 'В меню',
          emoji: 'BACK',
          premiumEnabled: p,
          callback_data: 'u:home',
        }),
      ],
    ],
  };
}

export function buildChatSettingsKeyboard(
  chat: ChatRecord,
  settings: BotSettings
): InlineKeyboardMarkup {
  const p = settings.premiumEmojiEnabled;
  const mode = chat.delivery_mode ?? settings.defaultGroupMode;
  const cap = chat.caption_style ?? settings.defaultCaptionStyle;

  return {
    inline_keyboard: [
      [
        makeBtn({
          text: `Режим: ${mode === 'instant' ? 'Мгновенный' : 'Список'}`,
          emoji: 'LIGHTNING',
          premiumEnabled: p,
          style: 'primary',
          callback_data: `cset:mode:${chat.id}`,
        }),
      ],
      [
        makeBtn({
          text: `Подпись: ${cap === 'rich' ? 'Карточка' : cap === 'compact' ? 'Компакт' : 'Минимал'}`,
          emoji: 'QUOTE_TEXT',
          premiumEnabled: p,
          callback_data: `cset:cap:${chat.id}`,
        }),
      ],
      [
        makeBtn({
          text: `Триггер «track»: ${chat.keyword_trigger ? 'Вкл' : 'Выкл'}`,
          emoji: 'COMMANDS',
          premiumEnabled: p,
          style: chat.keyword_trigger ? 'success' : undefined,
          callback_data: `cset:kw:${chat.id}`,
        }),
        makeBtn({
          text: `Автоочистка: ${chat.auto_delete_search ? 'Вкл' : 'Выкл'}`,
          emoji: 'TRASH',
          premiumEnabled: p,
          style: chat.auto_delete_search ? 'success' : undefined,
          callback_data: `cset:del:${chat.id}`,
        }),
      ],
      [
        makeBtn({
          text: 'Закрыть',
          emoji: 'CROSS',
          premiumEnabled: p,
          style: 'danger',
          callback_data: 'ui:close',
        }),
      ],
    ],
  };
}
