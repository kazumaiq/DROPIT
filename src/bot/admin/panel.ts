import {
  ALL_PROVIDERS,
  DEFAULT_BOT_SETTINGS,
  getBotName,
  OWNER_ADMIN_ID,
  PROVIDER_LABELS,
} from '../../config';
import type { Repository } from '../../db/repository';
import { setBotSetting } from '../../db/settings';
import { checkProvidersHealth } from '../../music/engine';
import { getSoundCloudClientId } from '../../music/providers/soundcloud';
import { diagnoseMp3Backends } from '../../music/providers/youtube';
import type { TelegramApi } from '../../telegram/api';
import {
  escapeHtml,
  formatNumber,
  formatTimestamp,
  truncate,
} from '../../telegram/helpers';
import type {
  BotSettings,
  CaptionStyle,
  DeliveryMode,
  Env,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  ProviderId,
  TgBotCommand,
  TgCallbackQuery,
  TgMessage,
  UserRecord,
} from '../../types';
import { em, makeBtn } from '../../ui/emoji';
import { diagnoseChannelAccess } from '../subscription';
import { buildMusicContext } from '../trackDelivery';
import { runBroadcast, type BroadcastPayload } from './broadcast';

export const PRIVATE_BOT_COMMANDS: TgBotCommand[] = [
  { command: 'start', description: 'Главное меню DROPIT' },
  { command: 'track', description: 'Найти и сразу получить трек' },
  { command: 'search', description: 'Поиск с выбором версии трека' },
  { command: 'top', description: 'Топ популярных треков' },
  { command: 'fav', description: 'Мои избранные треки' },
  { command: 'history', description: 'История прослушиваний' },
  { command: 'profile', description: 'Мой профиль и статистика' },
  { command: 'settings', description: 'Персональные настройки' },
  { command: 'help', description: 'Справка и фишки бота' },
];

export const GROUP_BOT_COMMANDS: TgBotCommand[] = [
  { command: 'track', description: 'Сразу отправить трек в чат' },
  { command: 'search', description: 'Найти трек и выбрать версию' },
  { command: 'top', description: 'Топ треков' },
  { command: 'settings', description: 'Настройки бота в чате (админы)' },
  { command: 'help', description: 'Как пользоваться ботом' },
];

export async function syncBotCommands(api: TelegramApi): Promise<void> {
  await Promise.all([
    api.setMyCommands(PRIVATE_BOT_COMMANDS, { type: 'all_private_chats' }),
    api.setMyCommands(GROUP_BOT_COMMANDS, { type: 'all_group_chats' }),
    api.setMyCommands(PRIVATE_BOT_COMMANDS, { type: 'default' }),
  ]);
}

function backHomeRow(p: boolean, extra?: InlineKeyboardButton): InlineKeyboardButton[] {
  const row: InlineKeyboardButton[] = [];
  if (extra) row.push(extra);
  row.push(
    makeBtn({
      text: 'Главная панель',
      emoji: 'CROWN',
      premiumEnabled: p,
      callback_data: 'adm:home',
    })
  );
  return row;
}

async function renderAdminDashboard(
  repo: Repository,
  settings: BotSettings,
  env: Env
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const stats = await repo.getStatsSummary();
  const botName = getBotName(env);

  const subBadge = settings.forceSubEnabled
    ? `${em('CHECK', p)} Вкл (${stats.activeChannels})`
    : `${em('CROSS', p)} Выкл`;
  const maintBadge = settings.maintenanceMode
    ? `${em('WARNING', p)} ТЕХРАБОТЫ`
    : `${em('VERIFY', p)} Онлайн`;

  const text = [
    `${em('CROWN', p)} <b>Админ-панель · ${escapeHtml(botName)}</b>`,
    ``,
    `<blockquote>${em('USERS', p)} <b>Юзеры:</b> <b>${formatNumber(stats.totalUsers)}</b> (24ч: ${formatNumber(stats.users24h)} · ЛС: ${formatNumber(stats.activeDmUsers)})`,
    `${em('GROUP', p)} <b>Группы:</b> <b>${formatNumber(stats.activeChats)}</b> / ${formatNumber(stats.totalChats)}`,
    `${em('DOWNLOAD', p)} <b>Скачиваний:</b> <b>${formatNumber(stats.totalDownloads)}</b> (24ч: ${formatNumber(stats.downloads24h)})`,
    `${em('LIGHTNING', p)} <b>Кэш треков:</b> <b>${formatNumber(stats.cachedTracks)}</b> (Instant: ${stats.cacheHitRate}%)`,
    `${em('TELEGRAM', p)} <b>Конверсия ОП:</b> <b>${formatNumber(stats.subConversions)}</b> (24ч: +${formatNumber(stats.subConversions24h)})`,
    `${em('SHIELD_CHECK', p)} <b>Статус:</b> ${maintBadge}  ·  <b>ОП:</b> ${subBadge}</blockquote>`,
    stats.recentErrors24h > 0
      ? `${em('WARNING', p)} Ошибок за 24ч: <b>${stats.recentErrors24h}</b> (смотри «Система»)`
      : `${em('SPARKLES', p)} Система работает чисто, ошибок за 24ч нет.`,
  ].join('\n');

  const reply_markup: InlineKeyboardMarkup = {
    inline_keyboard: [
      [
        makeBtn({ text: 'Аналитика', emoji: 'ANALYTICS', premiumEnabled: p, style: 'primary', callback_data: 'adm:stats' }),
        makeBtn({ text: 'Каналы (ОП)', emoji: 'MEGAPHONE', premiumEnabled: p, style: 'primary', callback_data: 'adm:ch' }),
      ],
      [
        makeBtn({ text: 'Рассылка', emoji: 'MEGAPHONE_LOUD', premiumEnabled: p, callback_data: 'adm:bcast' }),
        makeBtn({ text: 'Пользователи', emoji: 'USERS', premiumEnabled: p, callback_data: 'adm:users:0' }),
      ],
      [
        makeBtn({ text: 'Чаты / Группы', emoji: 'CHATS', premiumEnabled: p, callback_data: 'adm:chats:0' }),
        makeBtn({ text: 'Источники и кэш', emoji: 'MUSIC', premiumEnabled: p, callback_data: 'adm:src' }),
      ],
      [
        makeBtn({ text: 'Настройки', emoji: 'SLIDERS', premiumEnabled: p, callback_data: 'adm:set' }),
        makeBtn({ text: 'Система', emoji: 'CODE', premiumEnabled: p, callback_data: 'adm:sys' }),
      ],
      [
        makeBtn({ text: 'Обновить', emoji: 'REPEAT', premiumEnabled: p, callback_data: 'adm:home' }),
        makeBtn({ text: 'Закрыть', emoji: 'LOGOUT', premiumEnabled: p, style: 'danger', callback_data: 'ui:close' }),
      ],
    ],
  };

  return { text, reply_markup };
}

async function renderStatsScreen(
  repo: Repository,
  settings: BotSettings
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const [stats, providers, topTracks, topChats, topUsers] = await Promise.all([
    repo.getStatsSummary(),
    repo.getProviderBreakdown(),
    repo.getTopTracks(5),
    repo.listChats(5, 0),
    repo.listTopUsers(5),
  ]);

  const provLines =
    providers.length > 0
      ? providers
          .map(
            (pr) =>
              `• <b>${escapeHtml(PROVIDER_LABELS[pr.provider as ProviderId] ?? pr.provider)}:</b> ${formatNumber(pr.count)}`
          )
          .join('\n')
      : '• Пока нет данных';

  const trackLines =
    topTracks.length > 0
      ? topTracks
          .map(
            (t, i) =>
              `${i + 1}. ${escapeHtml(truncate(t.artist, 20))} — ${escapeHtml(truncate(t.title, 24))} (<b>${t.hits}</b>)`
          )
          .join('\n')
      : '• Пока нет данных';

  const chatLines =
    topChats.length > 0
      ? topChats
          .map(
            (c, i) =>
              `${i + 1}. ${escapeHtml(truncate(c.title, 26))} — <b>${formatNumber(c.downloads_count)}</b>`
          )
          .join('\n')
      : '• Бот ещё не добавлен в группы';

  const userLines =
    topUsers.length > 0
      ? topUsers
          .map(
            (u, i) =>
              `${i + 1}. ${escapeHtml(u.username ? `@${u.username}` : u.first_name)} — <b>${formatNumber(u.downloads_count)}</b>`
          )
          .join('\n')
      : '• Пока нет данных';

  const text = [
    `${em('STATS', p)} <b>Подробная аналитика</b>`,
    ``,
    `<blockquote>${em('USERS', p)} <b>Аудитория:</b> ${formatNumber(stats.totalUsers)} · 24ч: ${formatNumber(stats.users24h)} · 7д: ${formatNumber(stats.users7d)}`,
    `${em('STAR', p)} <b>VIP:</b> ${stats.vipUsers} · <b>Бан:</b> ${stats.bannedUsers}`,
    `${em('DOWNLOAD', p)} <b>Скачивания:</b> ${formatNumber(stats.totalDownloads)} · 24ч: ${formatNumber(stats.downloads24h)} · 7д: ${formatNumber(stats.downloads7d)}`,
    `${em('LIGHTNING', p)} <b>Кэш-хиты:</b> ${formatNumber(stats.cacheHits)} (${stats.cacheHitRate}%)`,
    `${em('TELEGRAM', p)} <b>Подписались через ОП:</b> ${formatNumber(stats.subConversions)} (24ч: +${formatNumber(stats.subConversions24h)})</blockquote>`,
    ``,
    `${em('GLOBE', p)} <b>По источникам:</b>`,
    `<blockquote>${provLines}</blockquote>`,
    `${em('CHART_UP', p)} <b>Топ-5 треков:</b>`,
    `<blockquote>${trackLines}</blockquote>`,
    `${em('GROUP', p)} <b>Топ-5 чатов:</b>`,
    `<blockquote>${chatLines}</blockquote>`,
    `${em('PROFILE_ONLINE', p)} <b>Топ-5 слушателей:</b>`,
    `<blockquote>${userLines}</blockquote>`,
  ].join('\n');

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        backHomeRow(
          p,
          makeBtn({ text: 'Обновить', emoji: 'REPEAT', premiumEnabled: p, callback_data: 'adm:stats' })
        ),
      ],
    },
  };
}

async function renderChannelsScreen(
  repo: Repository,
  settings: BotSettings
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const channels = await repo.listRequiredChannels(false);

  const lines =
    channels.length > 0
      ? channels
          .map(
            (ch) =>
              `${ch.is_active ? em('CHECK', p) : em('CROSS', p)} <b>${escapeHtml(ch.title)}</b> (<code>${escapeHtml(ch.chat_id)}</code>)\n   ${escapeHtml(ch.invite_url)}`
          )
          .join('\n')
      : `${em('INFO', p)} Каналы не добавлены.`;

  const text = [
    `${em('MEGAPHONE', p)} <b>Обязательная подписка (ОП)</b>`,
    ``,
    `<blockquote>${em('SWITCHES', p)} <b>Глобально:</b> ${settings.forceSubEnabled ? 'Включена' : 'Отключена'}`,
    `${em('SHIELD_CHECK', p)} <b>Режим:</b> ${settings.forceSubStrict ? 'Строгий (fail-closed)' : 'Мягкий (fail-open)'}`,
    `${em('CLOCK', p)} <b>Кэш проверки:</b> ${settings.subCacheTtlSec} сек.</blockquote>`,
    ``,
    `<b>Список каналов:</b>`,
    `<blockquote>${lines}</blockquote>`,
    `${em('WARNING', p)} <i>Важно: добавь бота в администраторы канала, чтобы Telegram разрешал проверку подписки.</i>`,
  ].join('\n');

  const rows: InlineKeyboardButton[][] = [
    [
      makeBtn({
        text: settings.forceSubEnabled ? 'ОП: ВКЛ' : 'ОП: ВЫКЛ',
        emoji: settings.forceSubEnabled ? 'CHECK' : 'CROSS',
        premiumEnabled: p,
        style: settings.forceSubEnabled ? 'success' : 'danger',
        callback_data: 'adm:ch:toggle_global',
      }),
      makeBtn({
        text: settings.forceSubStrict ? 'Строгий' : 'Мягкий',
        emoji: 'SHIELD_CHECK',
        premiumEnabled: p,
        callback_data: 'adm:ch:toggle_strict',
      }),
    ],
    [
      makeBtn({
        text: `Кэш ОП: ${settings.subCacheTtlSec}с`,
        emoji: 'CLOCK',
        premiumEnabled: p,
        callback_data: 'adm:ch:cycle_ttl',
      }),
      makeBtn({
        text: 'Проверить права',
        emoji: 'VERIFY',
        premiumEnabled: p,
        style: 'primary',
        callback_data: 'adm:ch:diag',
      }),
    ],
  ];

  for (const ch of channels) {
    rows.push([
      makeBtn({
        text: `${ch.is_active ? 'Вкл' : 'Выкл'} · ${truncate(ch.title, 20)}`,
        emoji: ch.is_active ? 'CHECK' : 'CROSS',
        premiumEnabled: p,
        callback_data: `adm:ch:tog:${ch.id}`,
      }),
      makeBtn({
        text: 'Удалить',
        emoji: 'TRASH',
        premiumEnabled: p,
        style: 'danger',
        callback_data: `adm:ch:del:${ch.id}`,
      }),
    ]);
  }

  rows.push([
    makeBtn({
      text: 'Добавить канал',
      emoji: 'MEGAPHONE_PLUS',
      premiumEnabled: p,
      style: 'success',
      callback_data: 'adm:ch:add',
    }),
  ]);
  rows.push(backHomeRow(p));

  return { text, reply_markup: { inline_keyboard: rows } };
}

async function renderSourcesScreen(
  repo: Repository,
  settings: BotSettings
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const stats = await repo.getStatsSummary();
  const scCid = await repo.getKv('sc:client_id');

  const provList = ALL_PROVIDERS.map((id) => {
    const active = settings.enabledProviders.includes(id);
    const label = PROVIDER_LABELS[id];
    const extra =
      id === 'custom'
        ? settings.customAudioApiUrl
          ? ` (${escapeHtml(truncate(settings.customAudioApiUrl, 28))})`
          : ' (не задан)'
        : '';
    return `${active ? em('CHECK', p) : em('CROSS', p)} <b>${label}</b>${extra}`;
  }).join('\n');

  const text = [
    `${em('MUSIC', p)} <b>Источники музыки и кэш</b>`,
    ``,
    `<blockquote>${provList}</blockquote>`,
    ``,
    `<blockquote>${em('CLOUD_DOWNLOAD', p)} <b>Треков в кэше D1:</b> <b>${formatNumber(stats.cachedTracks)}</b>`,
    `${em('LIGHTNING', p)} <b>Мгновенных выдач:</b> <b>${formatNumber(stats.cacheHits)}</b> (${stats.cacheHitRate}%)`,
    `${em('LINK', p)} <b>SoundCloud client_id:</b> ${scCid ? `<code>${scCid.slice(0, 8)}…</code>` : 'автопоиск при запросе'}</blockquote>`,
  ].join('\n');

  const providerRows: InlineKeyboardButton[][] = [];
  for (let i = 0; i < ALL_PROVIDERS.length; i += 2) {
    providerRows.push(
      ALL_PROVIDERS.slice(i, i + 2).map((id) => {
        const active = settings.enabledProviders.includes(id);
        return makeBtn({
          text: PROVIDER_LABELS[id],
          emoji: active ? 'CHECK' : 'CROSS',
          premiumEnabled: p,
          style: active ? 'success' : undefined,
          callback_data: `adm:src:tog:${id}`,
        });
      })
    );
  }

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        ...providerRows,
        [
          makeBtn({
            text: 'Тест поиска',
            emoji: 'LIGHTNING',
            premiumEnabled: p,
            style: 'primary',
            callback_data: 'adm:src:health',
          }),
          makeBtn({
            text: 'Тест MP3 загрузки',
            emoji: 'DOWNLOAD_MUSIC',
            premiumEnabled: p,
            style: 'primary',
            callback_data: 'adm:src:dl_test',
          }),
        ],
        [
          makeBtn({
            text: 'Включить все',
            emoji: 'CHECK_ALL',
            premiumEnabled: p,
            style: 'success',
            callback_data: 'adm:src:enable_all',
          }),
          makeBtn({
            text: 'Обновить SC ID',
            emoji: 'REPEAT',
            premiumEnabled: p,
            callback_data: 'adm:src:sc_refresh',
          }),
        ],
        [
          makeBtn({
            text: 'Задать Custom API',
            emoji: 'LINK',
            premiumEnabled: p,
            callback_data: 'adm:src:custom_url',
          }),
          makeBtn({
            text: 'Очистить кэш',
            emoji: 'TRASH',
            premiumEnabled: p,
            style: 'danger',
            callback_data: 'adm:src:clear_ask',
          }),
        ],
        backHomeRow(p),
      ],
    },
  };
}

function renderSettingsScreen(settings: BotSettings): {
  text: string;
  reply_markup: InlineKeyboardMarkup;
} {
  const p = settings.premiumEmojiEnabled;
  const capLabel: Record<CaptionStyle, string> = {
    rich: 'Премиум-карточка',
    compact: 'Компактный',
    minimal: 'Минимал',
  };

  const text = [
    `${em('SLIDERS', p)} <b>Глобальные настройки бота</b>`,
    ``,
    `<blockquote>${em('GROUP', p)} <b>Режим в чатах:</b> ${settings.defaultGroupMode === 'instant' ? 'Мгновенный дроп' : 'Список выбора'}`,
    `${em('PROFILE', p)} <b>Режим в ЛС:</b> ${settings.defaultDmMode === 'instant' ? 'Мгновенный дроп' : 'Список выбора'}`,
    `${em('QUOTE_TEXT', p)} <b>Стиль подписи:</b> ${capLabel[settings.defaultCaptionStyle]}`,
    `${em('SPARKLES', p)} <b>Премиум эмодзи:</b> ${settings.premiumEmojiEnabled ? 'Вкл' : 'Выкл'}`,
    `${em('DOC_LINES', p)} <b>Кнопка «Текст» (Lyrics):</b> ${settings.lyricsEnabled ? 'Вкл' : 'Выкл'}`,
    `${em('COMMANDS', p)} <b>Триггер «track / трек»:</b> ${settings.allowKeywordTrigger ? 'Вкл' : 'Только /track'}`,
    `${em('TRASH', p)} <b>Автоудаление «Ищу…»:</b> ${settings.autoDeleteSearching ? 'Вкл' : 'Выкл'}`,
    `${em('TIMER', p)} <b>Кулдаун (антиспам):</b> ${settings.rateLimitSeconds} сек.`,
    `${em('SHIELD_WARN', p)} <b>Техработы:</b> ${settings.maintenanceMode ? 'ВКЛЮЧЕНЫ' : 'Выкл'}`,
    `${em('TELEGRAM', p)} <b>Подвал треков:</b> ${settings.footerText || '<i>пусто</i>'}</blockquote>`,
  ].join('\n');

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        [
          makeBtn({
            text: `Чаты: ${settings.defaultGroupMode === 'instant' ? 'Дроп' : 'Список'}`,
            emoji: 'GROUP',
            premiumEnabled: p,
            callback_data: 'adm:set:grp_mode',
          }),
          makeBtn({
            text: `ЛС: ${settings.defaultDmMode === 'instant' ? 'Дроп' : 'Список'}`,
            emoji: 'PROFILE',
            premiumEnabled: p,
            callback_data: 'adm:set:dm_mode',
          }),
        ],
        [
          makeBtn({
            text: `Подпись: ${capLabel[settings.defaultCaptionStyle]}`,
            emoji: 'QUOTE_TEXT',
            premiumEnabled: p,
            callback_data: 'adm:set:cap',
          }),
          makeBtn({
            text: `Кулдаун: ${settings.rateLimitSeconds}с`,
            emoji: 'TIMER',
            premiumEnabled: p,
            callback_data: 'adm:set:rl',
          }),
        ],
        [
          makeBtn({
            text: `Эмодзи: ${settings.premiumEmojiEnabled ? 'Вкл' : 'Выкл'}`,
            emoji: 'SPARKLES',
            premiumEnabled: p,
            style: settings.premiumEmojiEnabled ? 'success' : undefined,
            callback_data: 'adm:set:emoji',
          }),
          makeBtn({
            text: `Текст песен: ${settings.lyricsEnabled ? 'Вкл' : 'Выкл'}`,
            emoji: 'DOC_LINES',
            premiumEnabled: p,
            style: settings.lyricsEnabled ? 'success' : undefined,
            callback_data: 'adm:set:lyrics',
          }),
        ],
        [
          makeBtn({
            text: `«track»: ${settings.allowKeywordTrigger ? 'Вкл' : 'Выкл'}`,
            emoji: 'COMMANDS',
            premiumEnabled: p,
            callback_data: 'adm:set:kw',
          }),
          makeBtn({
            text: `Автоочистка: ${settings.autoDeleteSearching ? 'Вкл' : 'Выкл'}`,
            emoji: 'TRASH',
            premiumEnabled: p,
            callback_data: 'adm:set:autodel',
          }),
        ],
        [
          makeBtn({
            text: 'Изменить подвал треков',
            emoji: 'EDIT',
            premiumEnabled: p,
            callback_data: 'adm:set:footer',
          }),
          makeBtn({
            text: settings.maintenanceMode ? 'Техработы: ВКЛ' : 'Техработы: Выкл',
            emoji: 'SHIELD_WARN',
            premiumEnabled: p,
            style: settings.maintenanceMode ? 'danger' : undefined,
            callback_data: 'adm:set:maint',
          }),
        ],
        [
          makeBtn({
            text: 'Синхронизировать команды TG',
            emoji: 'COMMANDS',
            premiumEnabled: p,
            style: 'primary',
            callback_data: 'adm:set:sync_cmds',
          }),
        ],
        backHomeRow(p),
      ],
    },
  };
}

async function renderUsersScreen(
  repo: Repository,
  settings: BotSettings,
  page: number,
  onlyBanned = false
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const perPage = 8;
  const users = await repo.listRecentUsers(perPage, page * perPage, onlyBanned);

  const lines =
    users.length > 0
      ? users
          .map((u) => {
            const flags = [
              u.is_admin ? '👑' : '',
              u.is_vip ? '⭐️' : '',
              u.is_banned ? '🚫' : '',
            ]
              .filter(Boolean)
              .join('');
            const label = u.username ? `@${u.username}` : truncate(u.first_name, 18);
            return `• <code>${u.id}</code> ${escapeHtml(label)} ${flags} · ⬇️${u.downloads_count}`;
          })
          .join('\n')
      : '• Список пуст';

  const text = [
    `${em('USERS', p)} <b>Пользователи${onlyBanned ? ' (Забаненные)' : ''}</b> · Стр. ${page + 1}`,
    ``,
    `<blockquote>${lines}</blockquote>`,
    `Нажми на пользователя ниже или воспользуйся поиском по ID / @username.`,
  ].join('\n');

  const rows: InlineKeyboardButton[][] = [
    [
      makeBtn({
        text: 'Найти по ID / @user',
        emoji: 'SEARCH',
        premiumEnabled: p,
        style: 'primary',
        callback_data: 'adm:usr:find',
      }),
      makeBtn({
        text: onlyBanned ? 'Все юзеры' : 'Забаненные',
        emoji: 'USER_BAN',
        premiumEnabled: p,
        callback_data: onlyBanned ? 'adm:users:0' : 'adm:users_ban:0',
      }),
    ],
  ];

  for (let i = 0; i < users.length; i += 2) {
    const chunk = users.slice(i, i + 2);
    rows.push(
      chunk.map((u) => ({
        text: truncate(u.username ? `@${u.username}` : `${u.first_name} (${u.id})`, 24),
        callback_data: `adm:usr:view:${u.id}`,
      }))
    );
  }

  const nav: InlineKeyboardButton[] = [];
  const prefix = onlyBanned ? 'adm:users_ban' : 'adm:users';
  if (page > 0) {
    nav.push(makeBtn({ text: 'Назад', emoji: 'BACK', premiumEnabled: p, callback_data: `${prefix}:${page - 1}` }));
  }
  if (users.length === perPage) {
    nav.push(makeBtn({ text: 'Далее', emoji: 'FORWARD', premiumEnabled: p, callback_data: `${prefix}:${page + 1}` }));
  }
  if (nav.length > 0) rows.push(nav);
  rows.push(backHomeRow(p));

  return { text, reply_markup: { inline_keyboard: rows } };
}

async function renderUserCard(
  repo: Repository,
  settings: BotSettings,
  target: UserRecord
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const favs = await repo.countFavorites(target.id);
  const isOwner = target.id === OWNER_ADMIN_ID;

  const text = [
    `${em('PROFILE_ONLINE', p)} <b>Карточка пользователя</b>`,
    ``,
    `<blockquote><b>ID:</b> <code>${target.id}</code>`,
    `<b>Имя:</b> ${escapeHtml(target.first_name)}${target.last_name ? ' ' + escapeHtml(target.last_name) : ''}`,
    `<b>Username:</b> ${target.username ? '@' + escapeHtml(target.username) : '—'}`,
    `<b>Язык:</b> ${escapeHtml(target.lang || '—')}`,
    `<b>Роли:</b> ${isOwner ? 'Владелец' : target.is_admin ? 'Админ' : target.is_vip ? 'VIP' : 'Обычный'}`,
    `<b>Бан:</b> ${target.is_banned ? 'Да (заблокирован)' : 'Нет'}`,
    `<b>Подписка ОП:</b> ${target.is_subscribed ? 'Да' : 'Нет'}`,
    `<b>Скачиваний:</b> <b>${formatNumber(target.downloads_count)}</b> · <b>Поисков:</b> ${formatNumber(target.searches_count)} · <b>Избр.:</b> ${favs}`,
    `<b>Первый визит:</b> ${formatTimestamp(target.first_seen_at)}`,
    `<b>Последняя активность:</b> ${formatTimestamp(target.last_seen_at)}</blockquote>`,
  ].join('\n');

  const rows: InlineKeyboardButton[][] = [];
  if (!isOwner) {
    rows.push([
      makeBtn({
        text: target.is_banned ? 'Разбанить' : 'Забанить',
        emoji: target.is_banned ? 'USER_OK' : 'USER_BAN',
        premiumEnabled: p,
        style: target.is_banned ? 'success' : 'danger',
        callback_data: `adm:usr:ban:${target.id}`,
      }),
      makeBtn({
        text: target.is_vip ? 'Снять VIP' : 'Выдать VIP',
        emoji: 'STAR',
        premiumEnabled: p,
        style: target.is_vip ? undefined : 'primary',
        callback_data: `adm:usr:vip:${target.id}`,
      }),
    ]);
    rows.push([
      makeBtn({
        text: target.is_admin ? 'Снять Админа' : 'Назначить Админом',
        emoji: 'CROWN',
        premiumEnabled: p,
        callback_data: `adm:usr:adm:${target.id}`,
      }),
    ]);
  }
  rows.push([
    makeBtn({
      text: 'Написать в ЛС',
      emoji: 'MESSAGE',
      premiumEnabled: p,
      style: 'primary',
      callback_data: `adm:usr:dm:${target.id}`,
    }),
  ]);
  rows.push(
    backHomeRow(
      p,
      makeBtn({ text: 'К юзерам', emoji: 'BACK', premiumEnabled: p, callback_data: 'adm:users:0' })
    )
  );

  return { text, reply_markup: { inline_keyboard: rows } };
}

async function renderChatsScreen(
  repo: Repository,
  settings: BotSettings,
  page: number
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const perPage = 8;
  const [chats, total] = await Promise.all([
    repo.listChats(perPage, page * perPage),
    repo.countChats(),
  ]);

  const lines =
    chats.length > 0
      ? chats
          .map((c) => {
            const st = !c.is_active ? '🚪' : c.is_enabled ? '✅' : '⏸';
            return `${st} <b>${escapeHtml(truncate(c.title, 26))}</b> · ⬇️${formatNumber(c.downloads_count)}`;
          })
          .join('\n')
      : '• Бот ещё не добавлен ни в одну группу.';

  const text = [
    `${em('CHATS', p)} <b>Подключённые чаты</b> (${total}) · Стр. ${page + 1}`,
    ``,
    `<blockquote>${lines}</blockquote>`,
  ].join('\n');

  const rows: InlineKeyboardButton[][] = [];
  for (const c of chats) {
    rows.push([
      makeBtn({
        text: `${truncate(c.title, 28)} (${c.downloads_count})`,
        emoji: c.is_active && c.is_enabled ? 'CHAT_OPEN' : 'CROSS',
        premiumEnabled: p,
        callback_data: `adm:chat:view:${c.id}`,
      }),
    ]);
  }

  const nav: InlineKeyboardButton[] = [];
  if (page > 0) {
    nav.push(makeBtn({ text: 'Назад', emoji: 'BACK', premiumEnabled: p, callback_data: `adm:chats:${page - 1}` }));
  }
  if ((page + 1) * perPage < total) {
    nav.push(makeBtn({ text: 'Далее', emoji: 'FORWARD', premiumEnabled: p, callback_data: `adm:chats:${page + 1}` }));
  }
  if (nav.length > 0) rows.push(nav);
  rows.push(backHomeRow(p));

  return { text, reply_markup: { inline_keyboard: rows } };
}

async function renderChatCard(
  repo: Repository,
  settings: BotSettings,
  chatId: number
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup } | null> {
  const chat = await repo.getChatById(chatId);
  if (!chat) return null;
  const p = settings.premiumEmojiEnabled;
  const mode = chat.delivery_mode ?? settings.defaultGroupMode;

  const text = [
    `${em('GROUP', p)} <b>Управление чатом</b>`,
    ``,
    `<blockquote><b>Название:</b> ${escapeHtml(chat.title)}`,
    `<b>ID:</b> <code>${chat.id}</code>`,
    `<b>Тип:</b> ${escapeHtml(chat.type)}`,
    `<b>Бот в чате:</b> ${chat.is_active ? 'Да' : 'Вышел / кикнут'}`,
    `<b>Работа бота:</b> ${chat.is_enabled ? 'Активен' : 'На паузе'}`,
    `<b>Режим:</b> ${mode === 'instant' ? 'Мгновенный дроп' : 'Список'}`,
    `<b>Триггер «track»:</b> ${chat.keyword_trigger ? 'Вкл' : 'Только /track'}`,
    `<b>Скачиваний:</b> <b>${formatNumber(chat.downloads_count)}</b>`,
    `<b>Добавлен:</b> ${formatTimestamp(chat.added_at)}</blockquote>`,
  ].join('\n');

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        [
          makeBtn({
            text: chat.is_enabled ? 'Поставить на паузу' : 'Включить чат',
            emoji: chat.is_enabled ? 'CROSS' : 'CHECK',
            premiumEnabled: p,
            style: chat.is_enabled ? 'danger' : 'success',
            callback_data: `adm:chat:en:${chat.id}`,
          }),
          makeBtn({
            text: `Режим: ${mode === 'instant' ? 'Дроп' : 'Список'}`,
            emoji: 'LIGHTNING',
            premiumEnabled: p,
            callback_data: `adm:chat:mode:${chat.id}`,
          }),
        ],
        [
          makeBtn({
            text: 'Выйти из чата',
            emoji: 'LOGOUT',
            premiumEnabled: p,
            style: 'danger',
            callback_data: `adm:chat:leave:${chat.id}`,
          }),
        ],
        backHomeRow(
          p,
          makeBtn({ text: 'К чатам', emoji: 'BACK', premiumEnabled: p, callback_data: 'adm:chats:0' })
        ),
      ],
    },
  };
}

async function renderBroadcastScreen(
  repo: Repository,
  settings: BotSettings
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const [stats, recent] = await Promise.all([
    repo.getStatsSummary(),
    repo.listRecentBroadcasts(5),
  ]);

  const historyLines =
    recent.length > 0
      ? recent
          .map(
            (b) =>
              `• <b>#${b.id}</b> [${b.target}] — ✅${b.sent_count} / ❌${b.failed_count} (${formatTimestamp(b.created_at)})`
          )
          .join('\n')
      : '• Рассылок ещё не было';

  const text = [
    `${em('MEGAPHONE_LOUD', p)} <b>Центр рассылок</b>`,
    ``,
    `<blockquote>${em('PROFILE', p)} <b>Доступно в ЛС:</b> <b>${formatNumber(stats.activeDmUsers)}</b>`,
    `${em('GROUP', p)} <b>Активных групп:</b> <b>${formatNumber(stats.activeChats)}</b></blockquote>`,
    ``,
    `<b>Последние рассылки:</b>`,
    `<blockquote>${historyLines}</blockquote>`,
    `Выбери аудиторию для новой рассылки (поддерживаются текст, фото, видео, форматирование и кнопка-ссылка):`,
  ].join('\n');

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        [
          makeBtn({
            text: `Личка (${stats.activeDmUsers})`,
            emoji: 'PROFILE',
            premiumEnabled: p,
            style: 'primary',
            callback_data: 'adm:bcast:new:users',
          }),
          makeBtn({
            text: `Группы (${stats.activeChats})`,
            emoji: 'GROUP',
            premiumEnabled: p,
            style: 'primary',
            callback_data: 'adm:bcast:new:chats',
          }),
        ],
        [
          makeBtn({
            text: `Всем (${stats.activeDmUsers + stats.activeChats})`,
            emoji: 'MEGAPHONE_LOUD',
            premiumEnabled: p,
            style: 'success',
            callback_data: 'adm:bcast:new:all',
          }),
        ],
        backHomeRow(p),
      ],
    },
  };
}

async function renderSystemScreen(
  api: TelegramApi,
  repo: Repository,
  settings: BotSettings
): Promise<{ text: string; reply_markup: InlineKeyboardMarkup }> {
  const p = settings.premiumEmojiEnabled;
  const [whInfo, me, errors] = await Promise.all([
    api.getWebhookInfo().catch(() => null),
    api.getMe().catch(() => null),
    repo.listRecentErrors(6),
  ]);

  const errLines =
    errors.length > 0
      ? errors
          .map(
            (e) =>
              `• <code>[${escapeHtml(e.scope)}]</code> ${escapeHtml(truncate(e.message, 65))}`
          )
          .join('\n')
      : `${em('CHECK', p)} Ошибок в журнале нет`;

  const text = [
    `${em('CODE', p)} <b>Система и диагностика</b>`,
    ``,
    `<blockquote>${em('BOT', p)} <b>Бот:</b> ${me?.username ? `@${escapeHtml(me.username)}` : '—'} (<code>${me?.id ?? '—'}</code>)`,
    `${em('CLOUD_DOWNLOAD', p)} <b>Платформа:</b> Cloudflare Workers + D1`,
    `${em('LINK', p)} <b>Webhook:</b> <code>${escapeHtml(truncate(whInfo?.url || 'не задан', 46))}</code>`,
    `${em('TIMER', p)} <b>Очередь updates:</b> ${whInfo?.pending_update_count ?? 0}`,
    whInfo?.last_error_message
      ? `${em('WARNING', p)} <b>Последняя ошибка TG:</b> ${escapeHtml(truncate(whInfo.last_error_message, 80))}`
      : `${em('VERIFY', p)} <b>Webhook статус:</b> ОК</blockquote>`,
    ``,
    `${em('BELL', p)} <b>Последние ошибки:</b>`,
    `<blockquote expandable>${errLines}</blockquote>`,
  ].join('\n');

  return {
    text,
    reply_markup: {
      inline_keyboard: [
        [
          makeBtn({
            text: 'Очистить журнал ошибок',
            emoji: 'TRASH',
            premiumEnabled: p,
            style: 'danger',
            callback_data: 'adm:sys:clear_logs',
          }),
          makeBtn({
            text: 'Обновить',
            emoji: 'REPEAT',
            premiumEnabled: p,
            callback_data: 'adm:sys',
          }),
        ],
        backHomeRow(p),
      ],
    },
  };
}

// ====================================
// Entrypoints for /admin, Callbacks, FSM
// ====================================

export async function openAdminPanel(
  api: TelegramApi,
  repo: Repository,
  settings: BotSettings,
  env: Env,
  chatId: number
): Promise<void> {
  const screen = await renderAdminDashboard(repo, settings, env);
  await api.sendMessage({
    chat_id: chatId,
    text: screen.text,
    reply_markup: screen.reply_markup,
  });
}

export async function handleAdminCallback(params: {
  api: TelegramApi;
  repo: Repository;
  settings: BotSettings;
  env: Env;
  cb: TgCallbackQuery;
  execCtx?: ExecutionContext;
}): Promise<boolean> {
  const { api, repo, env, cb, execCtx } = params;
  let settings = params.settings;
  const data = cb.data || '';
  if (!data.startsWith('adm:')) return false;

  const isAdm = await repo.isAdmin(cb.from.id);
  if (!isAdm) {
    await api.answerCallbackQuery(cb.id, { text: 'Недостаточно прав', show_alert: true });
    return true;
  }

  const msg = cb.message;
  if (!msg) {
    await api.answerCallbackQuery(cb.id);
    return true;
  }
  const chatId = msg.chat.id;
  const msgId = msg.message_id;
  const p = settings.premiumEmojiEnabled;

  // Cancel active FSM input
  if (data === 'adm:cancel') {
    await repo.clearAdminState(cb.from.id);
    await api.answerCallbackQuery(cb.id, { text: 'Отменено' });
    const home = await renderAdminDashboard(repo, settings, env);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...home });
    return true;
  }

  // Dashboard
  if (data === 'adm:home') {
    await repo.clearAdminState(cb.from.id);
    await api.answerCallbackQuery(cb.id);
    const home = await renderAdminDashboard(repo, settings, env);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...home });
    return true;
  }

  // Stats
  if (data === 'adm:stats') {
    await api.answerCallbackQuery(cb.id);
    const screen = await renderStatsScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  // Channels (Force Sub)
  if (data === 'adm:ch') {
    await api.answerCallbackQuery(cb.id);
    const screen = await renderChannelsScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:ch:toggle_global') {
    const next = !settings.forceSubEnabled;
    await setBotSetting(env.DB, 'forceSubEnabled', next);
    settings = { ...settings, forceSubEnabled: next };
    await api.answerCallbackQuery(cb.id, { text: next ? 'ОП включена' : 'ОП выключена' });
    const screen = await renderChannelsScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:ch:toggle_strict') {
    const next = !settings.forceSubStrict;
    await setBotSetting(env.DB, 'forceSubStrict', next);
    settings = { ...settings, forceSubStrict: next };
    await api.answerCallbackQuery(cb.id, { text: next ? 'Строгий режим' : 'Мягкий режим' });
    const screen = await renderChannelsScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:ch:cycle_ttl') {
    const steps = [0, 60, 300, 900, 1800];
    const idx = steps.indexOf(settings.subCacheTtlSec);
    const next = steps[(idx + 1) % steps.length];
    await setBotSetting(env.DB, 'subCacheTtlSec', next);
    settings = { ...settings, subCacheTtlSec: next };
    await api.answerCallbackQuery(cb.id, { text: `Кэш проверки: ${next} сек.` });
    const screen = await renderChannelsScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:ch:diag') {
    await api.answerCallbackQuery(cb.id, { text: 'Проверяю каналы…' });
    const channels = await repo.listRequiredChannels(false);
    const results = await diagnoseChannelAccess(api, channels);
    const lines =
      results.length > 0
        ? results
            .map((r) => {
              if (r.botCanCheck) {
                return `${em('VERIFY', p)} <b>${escapeHtml(r.chatTitle || r.channel.title)}</b> (<code>${escapeHtml(r.channel.chat_id)}</code>) — бот админ, проверка работает!`;
              }
              return `${em('WARNING', p)} <b>${escapeHtml(r.channel.title)}</b> (<code>${escapeHtml(r.channel.chat_id)}</code>) — ${escapeHtml(r.error || `статус бота: ${r.botStatus || 'нет доступа'} — добавь бота в админы канала!`)}`;
            })
            .join('\n')
        : 'Нет каналов для проверки.';

    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: `${em('SHIELD_CHECK', p)} <b>Диагностика прав бота в каналах</b>\n\n<blockquote>${lines}</blockquote>`,
      reply_markup: {
        inline_keyboard: [
          [
            makeBtn({ text: 'Назад к каналам', emoji: 'BACK', premiumEnabled: p, callback_data: 'adm:ch' }),
          ],
        ],
      },
    });
    return true;
  }

  if (data.startsWith('adm:ch:tog:')) {
    const id = Number.parseInt(data.slice('adm:ch:tog:'.length), 10);
    await repo.toggleRequiredChannel(id);
    await api.answerCallbackQuery(cb.id, { text: 'Статус канала обновлён' });
    const screen = await renderChannelsScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data.startsWith('adm:ch:del:')) {
    const id = Number.parseInt(data.slice('adm:ch:del:'.length), 10);
    await repo.deleteRequiredChannel(id);
    await api.answerCallbackQuery(cb.id, { text: 'Канал удалён' });
    const screen = await renderChannelsScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:ch:add') {
    await repo.setAdminState(cb.from.id, 'await_channel');
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: [
        `${em('MEGAPHONE_PLUS', p)} <b>Добавление обязательного канала</b>`,
        ``,
        `Отправь сообщение в одном из форматов:`,
        `<blockquote>• <code>@username</code> или <code>https://t.me/username</code>`,
        `• Для приватного канала: <code>-1001234567890 https://t.me/+invite Название</code></blockquote>`,
        `Не забудь добавить бота администратором в этот канал!`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [makeBtn({ text: 'Отмена', emoji: 'CROSS', premiumEnabled: p, style: 'danger', callback_data: 'adm:cancel' })],
        ],
      },
    });
    return true;
  }

  // Sources & Cache
  if (data === 'adm:src') {
    await api.answerCallbackQuery(cb.id);
    const screen = await renderSourcesScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data.startsWith('adm:src:tog:')) {
    const prov = data.slice('adm:src:tog:'.length) as ProviderId;
    const set = new Set(settings.enabledProviders);
    if (set.has(prov)) {
      if (set.size <= 1) {
        await api.answerCallbackQuery(cb.id, {
          text: 'Должен остаться хотя бы 1 активный источник!',
          show_alert: true,
        });
        return true;
      }
      set.delete(prov);
    } else {
      set.add(prov);
    }
    const next = ALL_PROVIDERS.filter((id) => set.has(id));
    await setBotSetting(env.DB, 'enabledProviders', next);
    settings = { ...settings, enabledProviders: next };
    await api.answerCallbackQuery(cb.id, { text: `${PROVIDER_LABELS[prov]} обновлён` });
    const screen = await renderSourcesScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:src:enable_all') {
    const next = [...DEFAULT_BOT_SETTINGS.enabledProviders];
    await setBotSetting(env.DB, 'enabledProviders', next);
    settings = { ...settings, enabledProviders: next };
    await api.answerCallbackQuery(cb.id, {
      text: `Включены все ${next.length} бесплатных источников`,
    });
    const screen = await renderSourcesScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:src:health') {
    await api.answerCallbackQuery(cb.id, { text: 'Тестирую источники…' });
    const musicCtx = buildMusicContext(repo, settings, 'auto');
    const results = await checkProvidersHealth(ALL_PROVIDERS, musicCtx);
    const lines = results
      .map((r) => {
        const icon = r.ok ? em('CHECK', p) : em('CROSS', p);
        const detail = r.ok
          ? `${r.count} треков · <code>${r.latencyMs}ms</code>`
          : `${escapeHtml(r.error || 'ошибка')} · <code>${r.latencyMs}ms</code>`;
        return `${icon} <b>${PROVIDER_LABELS[r.provider]}:</b> ${detail}`;
      })
      .join('\n');

    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: `${em('LIGHTNING', p)} <b>Тест поиска</b> (запрос: <code>Kordhell Murder In My Mind</code>)\n\n<blockquote>${lines}</blockquote>`,
      reply_markup: {
        inline_keyboard: [
          [
            makeBtn({ text: 'Повторить', emoji: 'REPEAT', premiumEnabled: p, callback_data: 'adm:src:health' }),
            makeBtn({ text: 'Назад', emoji: 'BACK', premiumEnabled: p, callback_data: 'adm:src' }),
          ],
        ],
      },
    });
    return true;
  }

  if (data === 'adm:src:dl_test') {
    await api.answerCallbackQuery(cb.id, { text: 'Тестирую 10 MP3-серверов (до 9с)…' });
    const musicCtx = buildMusicContext(repo, settings, 'auto');
    const results = await diagnoseMp3Backends('ykF-c68qTaI', musicCtx);
    const lines = results
      .map((r) => {
        const icon = r.ok ? em('CHECK', p) : em('CROSS', p);
        return `${icon} <b>${escapeHtml(r.name)}:</b> ${escapeHtml(r.detail)} · <code>${r.latencyMs}ms</code>`;
      })
      .join('\n');

    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: `${em('DOWNLOAD_MUSIC', p)} <b>Тест MP3-загрузчиков с Cloudflare</b> (<code>OXBRIDGE — LOQO</code>)\n\n<blockquote>${lines}</blockquote>`,
      reply_markup: {
        inline_keyboard: [
          [
            makeBtn({ text: 'Повторить', emoji: 'REPEAT', premiumEnabled: p, callback_data: 'adm:src:dl_test' }),
            makeBtn({ text: 'Назад', emoji: 'BACK', premiumEnabled: p, callback_data: 'adm:src' }),
          ],
        ],
      },
    });
    return true;
  }

  if (data === 'adm:src:sc_refresh') {
    await api.answerCallbackQuery(cb.id, { text: 'Обновляю SoundCloud client_id…' });
    const musicCtx = buildMusicContext(repo, settings, 'auto');
    const fresh = await getSoundCloudClientId(musicCtx, true);
    await api.sendMessage({
      chat_id: chatId,
      text: fresh
        ? `${em('CHECK', p)} SoundCloud <code>client_id</code> обновлён: <code>${fresh.slice(0, 10)}…</code>`
        : `${em('CROSS', p)} Не удалось получить новый SoundCloud client_id.`,
    });
    const screen = await renderSourcesScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:src:custom_url') {
    await repo.setAdminState(cb.from.id, 'await_custom_api');
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: [
        `${em('LINK', p)} <b>Custom Audio API URL</b>`,
        ``,
        `Отправь базовый URL своего HTTP-бэкенда (например <code>https://music.example.com</code>) или отправь <code>-</code> чтобы очистить.`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [makeBtn({ text: 'Отмена', emoji: 'CROSS', premiumEnabled: p, style: 'danger', callback_data: 'adm:cancel' })],
        ],
      },
    });
    return true;
  }

  if (data === 'adm:src:clear_ask') {
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: `${em('WARNING', p)} <b>Очистить весь кэш треков?</b>\n\n<blockquote>Удалятся сохранённые Telegram file_id — треки будут скачиваться заново при следующих запросах.</blockquote>`,
      reply_markup: {
        inline_keyboard: [
          [
            makeBtn({ text: 'Да, очистить', emoji: 'TRASH', premiumEnabled: p, style: 'danger', callback_data: 'adm:src:clear_yes' }),
            makeBtn({ text: 'Отмена', emoji: 'BACK', premiumEnabled: p, callback_data: 'adm:src' }),
          ],
        ],
      },
    });
    return true;
  }

  if (data === 'adm:src:clear_yes') {
    const deleted = await repo.clearTrackCache();
    await api.answerCallbackQuery(cb.id, { text: `Удалено записей: ${deleted}`, show_alert: true });
    const screen = await renderSourcesScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  // Settings
  if (data === 'adm:set' || data.startsWith('adm:set:')) {
    const sub = data.slice('adm:set:'.length);
    if (sub === 'grp_mode') {
      const next: DeliveryMode = settings.defaultGroupMode === 'instant' ? 'picker' : 'instant';
      await setBotSetting(env.DB, 'defaultGroupMode', next);
      settings = { ...settings, defaultGroupMode: next };
    } else if (sub === 'dm_mode') {
      const next: DeliveryMode = settings.defaultDmMode === 'instant' ? 'picker' : 'instant';
      await setBotSetting(env.DB, 'defaultDmMode', next);
      settings = { ...settings, defaultDmMode: next };
    } else if (sub === 'cap') {
      const order: CaptionStyle[] = ['rich', 'compact', 'minimal'];
      const next = order[(order.indexOf(settings.defaultCaptionStyle) + 1) % order.length];
      await setBotSetting(env.DB, 'defaultCaptionStyle', next);
      settings = { ...settings, defaultCaptionStyle: next };
    } else if (sub === 'rl') {
      const steps = [0, 2, 5, 10, 15];
      const next = steps[(steps.indexOf(settings.rateLimitSeconds) + 1) % steps.length];
      await setBotSetting(env.DB, 'rateLimitSeconds', next);
      settings = { ...settings, rateLimitSeconds: next };
    } else if (sub === 'emoji') {
      const next = !settings.premiumEmojiEnabled;
      await setBotSetting(env.DB, 'premiumEmojiEnabled', next);
      settings = { ...settings, premiumEmojiEnabled: next };
    } else if (sub === 'lyrics') {
      const next = !settings.lyricsEnabled;
      await setBotSetting(env.DB, 'lyricsEnabled', next);
      settings = { ...settings, lyricsEnabled: next };
    } else if (sub === 'kw') {
      const next = !settings.allowKeywordTrigger;
      await setBotSetting(env.DB, 'allowKeywordTrigger', next);
      settings = { ...settings, allowKeywordTrigger: next };
    } else if (sub === 'autodel') {
      const next = !settings.autoDeleteSearching;
      await setBotSetting(env.DB, 'autoDeleteSearching', next);
      settings = { ...settings, autoDeleteSearching: next };
    } else if (sub === 'maint') {
      const next = !settings.maintenanceMode;
      await setBotSetting(env.DB, 'maintenanceMode', next);
      settings = { ...settings, maintenanceMode: next };
    } else if (sub === 'footer') {
      await repo.setAdminState(cb.from.id, 'await_footer');
      await api.answerCallbackQuery(cb.id);
      await api.editMessageText({
        chat_id: chatId,
        message_id: msgId,
        text: [
          `${em('EDIT', p)} <b>Подвал под треками (Footer)</b>`,
          ``,
          `Отправь новый текст (можно использовать HTML, например <code>&lt;a href="https://t.me/kazumaiqq"&gt;@kazumaiqq&lt;/a&gt;</code>) или отправь <code>-</code> чтобы убрать подвал.`,
        ].join('\n'),
        reply_markup: {
          inline_keyboard: [
            [makeBtn({ text: 'Отмена', emoji: 'CROSS', premiumEnabled: p, style: 'danger', callback_data: 'adm:cancel' })],
          ],
        },
      });
      return true;
    } else if (sub === 'sync_cmds') {
      await syncBotCommands(api);
      await api.answerCallbackQuery(cb.id, {
        text: 'Команды Telegram успешно синхронизированы!',
        show_alert: true,
      });
      return true;
    }

    await api.answerCallbackQuery(cb.id, { text: 'Обновлено' });
    const screen = renderSettingsScreen(settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  // Users management
  if (data.startsWith('adm:users:') || data.startsWith('adm:users_ban:')) {
    const onlyBanned = data.startsWith('adm:users_ban:');
    const page = Math.max(0, Number.parseInt(data.split(':')[2] || '0', 10) || 0);
    await api.answerCallbackQuery(cb.id);
    const screen = await renderUsersScreen(repo, settings, page, onlyBanned);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:usr:find') {
    await repo.setAdminState(cb.from.id, 'await_user_search');
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: `${em('SEARCH', p)} <b>Поиск пользователя</b>\n\nОтправь Telegram ID (например <code>881379104</code>) или <code>@username</code>:`,
      reply_markup: {
        inline_keyboard: [
          [makeBtn({ text: 'Отмена', emoji: 'CROSS', premiumEnabled: p, style: 'danger', callback_data: 'adm:cancel' })],
        ],
      },
    });
    return true;
  }

  if (data.startsWith('adm:usr:')) {
    const [, , action, targetIdStr] = data.split(':');
    const targetId = Number.parseInt(targetIdStr || '0', 10);
    let target = await repo.getUserById(targetId);
    if (!target) {
      await api.answerCallbackQuery(cb.id, { text: 'Пользователь не найден', show_alert: true });
      return true;
    }

    if (action === 'ban' && target.id !== OWNER_ADMIN_ID) {
      await repo.setUserFlag(target.id, 'is_banned', target.is_banned !== 1);
      target = (await repo.getUserById(target.id))!;
      await api.answerCallbackQuery(cb.id, { text: target.is_banned ? 'Пользователь забанен' : 'Пользователь разбанен' });
    } else if (action === 'vip') {
      await repo.setUserFlag(target.id, 'is_vip', target.is_vip !== 1);
      target = (await repo.getUserById(target.id))!;
      await api.answerCallbackQuery(cb.id, { text: target.is_vip ? 'VIP выдан' : 'VIP снят' });
    } else if (action === 'adm' && target.id !== OWNER_ADMIN_ID) {
      await repo.setUserFlag(target.id, 'is_admin', target.is_admin !== 1);
      target = (await repo.getUserById(target.id))!;
      await api.answerCallbackQuery(cb.id, { text: target.is_admin ? 'Назначен админом' : 'Права админа сняты' });
    } else if (action === 'dm') {
      await repo.setAdminState(cb.from.id, 'await_user_dm', { targetUserId: target.id });
      await api.answerCallbackQuery(cb.id);
      await api.editMessageText({
        chat_id: chatId,
        message_id: msgId,
        text: `${em('MESSAGE', p)} <b>Сообщение пользователю</b> <code>${target.id}</code>\n\nОтправь текст (или медиа), которое бот перешлёт ему в ЛС:`,
        reply_markup: {
          inline_keyboard: [
            [makeBtn({ text: 'Отмена', emoji: 'CROSS', premiumEnabled: p, style: 'danger', callback_data: 'adm:cancel' })],
          ],
        },
      });
      return true;
    } else {
      await api.answerCallbackQuery(cb.id);
    }

    const card = await renderUserCard(repo, settings, target);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...card });
    return true;
  }

  // Chats management
  if (data.startsWith('adm:chats:')) {
    const page = Math.max(0, Number.parseInt(data.slice('adm:chats:'.length), 10) || 0);
    await api.answerCallbackQuery(cb.id);
    const screen = await renderChatsScreen(repo, settings, page);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data.startsWith('adm:chat:')) {
    const [, , action, chatIdStr] = data.split(':');
    const targetChatId = Number.parseInt(chatIdStr || '0', 10);
    const chat = await repo.getChatById(targetChatId);
    if (!chat) {
      await api.answerCallbackQuery(cb.id, { text: 'Чат не найден' });
      return true;
    }

    if (action === 'en') {
      await repo.updateChatSettings(targetChatId, { is_enabled: chat.is_enabled !== 1 });
      await api.answerCallbackQuery(cb.id, { text: 'Статус чата обновлён' });
    } else if (action === 'mode') {
      const curr = chat.delivery_mode ?? settings.defaultGroupMode;
      await repo.updateChatSettings(targetChatId, {
        delivery_mode: curr === 'instant' ? 'picker' : 'instant',
      });
      await api.answerCallbackQuery(cb.id, { text: 'Режим чата изменён' });
    } else if (action === 'leave') {
      await api.leaveChat(targetChatId).catch(() => false);
      await repo.setChatActive(targetChatId, false);
      await api.answerCallbackQuery(cb.id, { text: 'Бот вышел из чата', show_alert: true });
    } else {
      await api.answerCallbackQuery(cb.id);
    }

    const card = await renderChatCard(repo, settings, targetChatId);
    if (card) {
      await api.editMessageText({ chat_id: chatId, message_id: msgId, ...card });
    }
    return true;
  }

  // Broadcasts
  if (data === 'adm:bcast') {
    await api.answerCallbackQuery(cb.id);
    const screen = await renderBroadcastScreen(repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data.startsWith('adm:bcast:new:')) {
    const target = data.slice('adm:bcast:new:'.length) as 'users' | 'chats' | 'all';
    await repo.setAdminState(cb.from.id, 'await_broadcast_msg', { target });
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: [
        `${em('MEGAPHONE_PLUS', p)} <b>Новая рассылка</b> (цель: <code>${target}</code>)`,
        ``,
        `Отправь пост для рассылки — это может быть текст с премиум-эмодзи, фото, видео, аудио или пересланное сообщение.`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [makeBtn({ text: 'Отмена', emoji: 'CROSS', premiumEnabled: p, style: 'danger', callback_data: 'adm:cancel' })],
        ],
      },
    });
    return true;
  }

  if (data === 'adm:bcast:add_btn') {
    const st = await repo.getAdminState(cb.from.id);
    if (!st) {
      await api.answerCallbackQuery(cb.id, { text: 'Сессия рассылки истекла' });
      return true;
    }
    const payload = JSON.parse(st.data_json) as BroadcastPayload;
    await repo.setAdminState(cb.from.id, 'await_broadcast_btn', payload as unknown as Record<string, unknown>);
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: `${em('LINK', p)} Отправь кнопку в формате:\n<code>Текст кнопки | https://t.me/kazumaiqq</code>`,
      reply_markup: {
        inline_keyboard: [
          [makeBtn({ text: 'Отмена', emoji: 'CROSS', premiumEnabled: p, style: 'danger', callback_data: 'adm:cancel' })],
        ],
      },
    });
    return true;
  }

  if (data === 'adm:bcast:confirm') {
    const st = await repo.getAdminState(cb.from.id);
    if (!st) {
      await api.answerCallbackQuery(cb.id, { text: 'Сессия рассылки истекла', show_alert: true });
      return true;
    }
    const payload = JSON.parse(st.data_json) as BroadcastPayload;
    await repo.clearAdminState(cb.from.id);
    await api.answerCallbackQuery(cb.id, { text: 'Рассылка запущена!' });

    await api.editMessageText({
      chat_id: chatId,
      message_id: msgId,
      text: `${em('LOADING', p)} <b>Рассылка запущена…</b>\n\n<blockquote>Идёт аккуратная отправка с соблюдением лимитов Telegram. Отчёт появится здесь автоматически.</blockquote>`,
    });

    const job = runBroadcast({
      api,
      repo,
      settings,
      adminId: cb.from.id,
      statusChatId: chatId,
      statusMessageId: msgId,
      payload,
    });

    if (execCtx) {
      execCtx.waitUntil(job);
    } else {
      await job;
    }
    return true;
  }

  // System & logs
  if (data === 'adm:sys') {
    await api.answerCallbackQuery(cb.id);
    const screen = await renderSystemScreen(api, repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  if (data === 'adm:sys:clear_logs') {
    await repo.clearErrorLogs();
    await api.answerCallbackQuery(cb.id, { text: 'Журнал ошибок очищен' });
    const screen = await renderSystemScreen(api, repo, settings);
    await api.editMessageText({ chat_id: chatId, message_id: msgId, ...screen });
    return true;
  }

  await api.answerCallbackQuery(cb.id);
  return true;
}

/**
 * Handles stateful text/media inputs in DM when an admin is inside an interactive admin prompt.
 */
export async function handleAdminStateInput(
  api: TelegramApi,
  repo: Repository,
  settings: BotSettings,
  env: Env,
  msg: TgMessage
): Promise<boolean> {
  if (msg.chat.type !== 'private' || !msg.from) return false;
  const st = await repo.getAdminState(msg.from.id);
  if (!st) return false;

  const isAdm = await repo.isAdmin(msg.from.id);
  if (!isAdm) {
    await repo.clearAdminState(msg.from.id);
    return false;
  }

  const p = settings.premiumEmojiEnabled;
  const text = (msg.text || '').trim();

  if (text === '/cancel') {
    await repo.clearAdminState(msg.from.id);
    const home = await renderAdminDashboard(repo, settings, env);
    await api.sendMessage({ chat_id: msg.chat.id, ...home });
    return true;
  }

  if (st.state === 'await_channel') {
    const parts = text.split(/\s+/);
    let chatId = parts[0] || '';
    let url = parts[1] || '';
    let title = parts.slice(2).join(' ').trim();

    if (/^https?:\/\/t\.me\/([a-zA-Z0-9_]+)$/i.test(chatId)) {
      const uname = chatId.replace(/^https?:\/\/t\.me\//i, '').replace(/\/.*$/, '');
      chatId = `@${uname}`;
      url = `https://t.me/${uname}`;
    } else if (chatId.startsWith('@')) {
      url = url || `https://t.me/${chatId.slice(1)}`;
    } else if (/^-100\d+$/.test(chatId)) {
      if (!url || !/^https?:\/\//i.test(url)) {
        await api.sendMessage({
          chat_id: msg.chat.id,
          text: `${em('WARNING', p)} Для приватного ID <code>-100…</code> укажи invite-ссылку через пробел:\n<code>-1001234567890 https://t.me/+abc Название</code>`,
        });
        return true;
      }
    } else {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: `${em('WARNING', p)} Неверный формат. Отправь <code>@username</code>, <code>https://t.me/username</code> или <code>-100ID https://t.me/+invite</code>.`,
      });
      return true;
    }

    // Try auto-fetching channel title from Telegram
    if (!title) {
      const chatInfo = await api.getChat(chatId).catch(() => null);
      title = chatInfo?.title || chatId.replace(/^@/, '').toUpperCase();
    }

    await repo.addRequiredChannel(chatId, title, url);
    await repo.clearAdminState(msg.from.id);

    const screen = await renderChannelsScreen(repo, settings);
    await api.sendMessage({
      chat_id: msg.chat.id,
      text: `${em('CHECK', p)} Канал <b>${escapeHtml(title)}</b> добавлен!\n\n${screen.text}`,
      reply_markup: screen.reply_markup,
    });
    return true;
  }

  if (st.state === 'await_footer') {
    const nextFooter = text === '-' ? '' : text;
    await setBotSetting(env.DB, 'footerText', nextFooter);
    await repo.clearAdminState(msg.from.id);
    const updated = { ...settings, footerText: nextFooter };
    const screen = renderSettingsScreen(updated);
    await api.sendMessage({ chat_id: msg.chat.id, ...screen });
    return true;
  }

  if (st.state === 'await_custom_api') {
    const nextUrl = text === '-' ? '' : text;
    if (nextUrl && !/^https?:\/\//i.test(nextUrl)) {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: `${em('WARNING', p)} URL должен начинаться с <code>https://</code> или отправь <code>-</code> для очистки.`,
      });
      return true;
    }
    await setBotSetting(env.DB, 'customAudioApiUrl', nextUrl);
    await repo.clearAdminState(msg.from.id);
    const updated = { ...settings, customAudioApiUrl: nextUrl };
    const screen = await renderSourcesScreen(repo, updated);
    await api.sendMessage({ chat_id: msg.chat.id, ...screen });
    return true;
  }

  if (st.state === 'await_user_search') {
    const found = await repo.findUserByQuery(text);
    await repo.clearAdminState(msg.from.id);
    if (!found) {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: `${em('CROSS', p)} Пользователь <code>${escapeHtml(text)}</code> не найден в базе.`,
        reply_markup: {
          inline_keyboard: [backHomeRow(p)],
        },
      });
      return true;
    }
    const card = await renderUserCard(repo, settings, found);
    await api.sendMessage({ chat_id: msg.chat.id, ...card });
    return true;
  }

  if (st.state === 'await_user_dm') {
    const data = JSON.parse(st.data_json) as { targetUserId: number };
    await repo.clearAdminState(msg.from.id);
    try {
      await api.copyMessage({
        chat_id: data.targetUserId,
        from_chat_id: msg.chat.id,
        message_id: msg.message_id,
      });
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: `${em('CHECK', p)} Сообщение доставлено пользователю <code>${data.targetUserId}</code>.`,
        reply_markup: { inline_keyboard: [backHomeRow(p)] },
      });
    } catch (err) {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: `${em('CROSS', p)} Не удалось отправить: ${escapeHtml(err instanceof Error ? err.message : String(err))}`,
        reply_markup: { inline_keyboard: [backHomeRow(p)] },
      });
    }
    return true;
  }

  if (st.state === 'await_broadcast_msg') {
    const prev = JSON.parse(st.data_json) as { target: 'users' | 'chats' | 'all' };
    const payload: BroadcastPayload = {
      target: prev.target,
      fromChatId: msg.chat.id,
      messageId: msg.message_id,
    };
    await repo.setAdminState(msg.from.id, 'broadcast_ready', payload as unknown as Record<string, unknown>);
    await api.sendMessage({
      chat_id: msg.chat.id,
      text: [
        `${em('EYE', p)} <b>Предпросмотр готов!</b>`,
        ``,
        `<blockquote>Аудитория: <code>${payload.target}</code>`,
        `Пост сохранён. Можешь добавить URL-кнопку или сразу запускать рассылку.</blockquote>`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            makeBtn({
              text: 'Добавить URL-кнопку',
              emoji: 'LINK',
              premiumEnabled: p,
              callback_data: 'adm:bcast:add_btn',
            }),
          ],
          [
            makeBtn({
              text: 'Запустить рассылку',
              emoji: 'CHECK',
              premiumEnabled: p,
              style: 'success',
              callback_data: 'adm:bcast:confirm',
            }),
            makeBtn({
              text: 'Отмена',
              emoji: 'CROSS',
              premiumEnabled: p,
              style: 'danger',
              callback_data: 'adm:cancel',
            }),
          ],
        ],
      },
    });
    return true;
  }

  if (st.state === 'await_broadcast_btn') {
    const parts = text.split('|').map((s) => s.trim());
    if (parts.length < 2 || !/^https?:\/\//i.test(parts[1])) {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: `${em('WARNING', p)} Неверный формат. Пример:\n<code>Открыть канал | https://t.me/kazumaiqq</code>`,
      });
      return true;
    }
    const payload = JSON.parse(st.data_json) as BroadcastPayload;
    payload.buttonText = parts[0].slice(0, 48);
    payload.buttonUrl = parts[1];
    await repo.setAdminState(msg.from.id, 'broadcast_ready', payload as unknown as Record<string, unknown>);

    await api.sendMessage({
      chat_id: msg.chat.id,
      text: [
        `${em('CHECK', p)} <b>Кнопка добавлена!</b>`,
        ``,
        `<blockquote>Кнопка: <b>${escapeHtml(payload.buttonText)}</b> → ${escapeHtml(payload.buttonUrl)}`,
        `Аудитория: <code>${payload.target}</code></blockquote>`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            makeBtn({
              text: 'Запустить рассылку',
              emoji: 'CHECK',
              premiumEnabled: p,
              style: 'success',
              callback_data: 'adm:bcast:confirm',
            }),
            makeBtn({
              text: 'Отмена',
              emoji: 'CROSS',
              premiumEnabled: p,
              style: 'danger',
              callback_data: 'adm:cancel',
            }),
          ],
        ],
      },
    });
    return true;
  }

  return false;
}
