import { PROVIDER_LABELS } from '../config';
import {
  escapeHtml,
  formatBytes,
  formatDuration,
  formatNumber,
  formatTimestamp,
  formatUserMention,
  truncate,
} from '../telegram/helpers';
import type {
  BotSettings,
  CaptionStyle,
  ChatRecord,
  FavoriteRecord,
  ProviderId,
  RequiredChannel,
  TgUser,
  TrackCacheRecord,
  UserRecord,
} from '../types';
import { em } from './emoji';

export interface TrackDisplayInfo {
  title: string;
  artist: string;
  duration: number;
  quality: string;
  provider: string;
  fromCache?: boolean;
  fileSize?: number;
}

export function providerBadge(provider: string): string {
  return PROVIDER_LABELS[provider as ProviderId] ?? provider;
}

export function formatWelcomeDm(
  botName: string,
  user: TgUser,
  settings: BotSettings,
  isAdmin: boolean
): string {
  const p = settings.premiumEmojiEnabled;
  const name = escapeHtml(user.first_name || 'друг');
  const lines = [
    `${em('DIAMOND_SPARKLE', p)} <b>${escapeHtml(botName)}</b> — музыка без рекламы`,
    ``,
    `Привет, <b>${name}</b>! Нахожу и мгновенно отправляю треки в MP3 прямо в личку и в любые групповые чаты.`,
    ``,
    `<blockquote>${em('MUSIC', p)} <b>В группе:</b> напиши <code>track Kordhell</code> или <code>трек название</code>`,
    `${em('SEARCH', p)} <b>Выбор версии:</b> <code>поиск название</code> или <code>/search</code>`,
    `${em('LIGHTNING', p)} <b>В личке:</b> просто отправь название трека или ссылку YouTube / SoundCloud`,
    `${em('SHIELD_CHECK', p)} <b>Чистый чат:</b> никаких рекламных постов и спама</blockquote>`,
    ``,
    `${em('WARNING', p)} <b>Для работы в чате:</b> добавь бота и <b>обязательно выдай ему права администратора</b> (см. кнопку <i>«Как добавить в чат»</i>).`,
  ];

  if (isAdmin) {
    lines.push(
      ``,
      `${em('CROWN', p)} <i>Доступ администратора активен — используй кнопку ниже или </i><code>/admin</code>`
    );
  }

  return lines.join('\n');
}

export function formatAddToChatGuide(
  botName: string,
  botUsername: string | undefined,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  const mention = botUsername ? `@${escapeHtml(botUsername)}` : `<b>${escapeHtml(botName)}</b>`;
  return [
    `${em('ADD_PEOPLE', p)} <b>Как добавить ${escapeHtml(botName)} в чат</b>`,
    ``,
    `<blockquote><b>1.</b> Нажми кнопку <b>«Добавить бота в чат (админом)»</b> ниже и выбери нужную группу.`,
    `<b>2.</b> <b>Обязательно назначь бота администратором чата</b> — подтверди выдачу прав администратора при добавлении (или открой <i>Настройки чата → Администраторы → Добавить администратора → ${mention}</i>).`,
    `<b>3.</b> Готово! Просто напиши в чате <code>track название</code> или <code>трек название</code> — бот сразу скинет MP3.</blockquote>`,
    ``,
    `<blockquote>${em('SHIELD_WARN', p)} <b>Зачем боту права администратора?</b>`,
    `• Без прав админа Telegram скрывает обычные сообщения <code>track ...</code> и бот не сможет на них реагировать.`,
    `• Права на удаление сообщений нужны, чтобы бот аккуратно убирал временные статусы «Ищу…» и не засорял чат.</blockquote>`,
    ``,
    `${em('SETTINGS', p)} После добавления админы группы могут настроить стиль карточек и режим выдачи командой <code>/settings</code>.`,
  ].join('\n');
}

export function formatGroupWelcome(
  botName: string,
  botUsername: string | undefined,
  settings: BotSettings,
  isBotAdmin = false
): string {
  const p = settings.premiumEmojiEnabled;
  const mention = botUsername ? `@${escapeHtml(botUsername)}` : `<b>${escapeHtml(botName)}</b>`;
  const adminNotice = isBotAdmin
    ? `${em('VERIFY', p)} <b>Права администратора выданы</b> — бот полностью готов к работе!`
    : [
        `<blockquote>${em('WARNING', p)} <b>Важно: выдай боту права администратора!</b>`,
        `Открой <i>Настройки чата → Администраторы → Добавить → ${mention}</i>.`,
        `Без прав админа Telegram скрывает сообщения <code>track ...</code> и бот не сможет отвечать и убирать статусы загрузки.</blockquote>`,
      ].join('\n');

  return [
    `${em('DIAMOND_SPARKLE', p)} <b>${escapeHtml(botName)} подключён к чату!</b>`,
    ``,
    adminNotice,
    ``,
    `<blockquote>${em('DOWNLOAD_MUSIC', p)} <b>Мгновенный трек:</b> <code>track название</code> или <code>трек название</code>`,
    `${em('LIST', p)} <b>Список версий:</b> <code>поиск название</code> или <code>/search название</code>`,
    `${em('LIGHTNING', p)} <b>Через упоминание:</b> <code>${mention} название</code>`,
    `${em('SHIELD_CHECK', p)} <b>Ноль рекламы</b> — только чистая музыка в MP3</blockquote>`,
    ``,
    `${em('SETTINGS', p)} Админы чата могут настроить формат и режим командой <code>/settings</code>`,
  ].join('\n');
}

export function formatHelpMessage(
  botName: string,
  botUsername: string | undefined,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  const inlineHint = botUsername ? `@${escapeHtml(botUsername)} Kordhell` : '@bot Kordhell';
  return [
    `${em('INFO', p)} <b>Справка · ${escapeHtml(botName)}</b>`,
    ``,
    `<blockquote>${em('DOWNLOAD_MUSIC', p)} <b>Основные команды</b>`,
    `• <code>track название</code> / <code>трек название</code> — сразу прислать MP3`,
    `• <code>поиск название</code> / <code>/search название</code> — выбрать из списка`,
    `• <code>/top</code> — популярные треки в боте`,
    `• <code>/fav</code> — твои сохранённые треки`,
    `• <code>/history</code> — последние прослушивания`,
    `• <code>/profile</code> — твоя статистика`,
    `• <code>/settings</code> — настройки (для ЛС и для админов чата)</blockquote>`,
    ``,
    `<blockquote>${em('ADD_PEOPLE', p)} <b>Добавление в групповой чат</b>`,
    `• Добавь бота в группу и <b>обязательно назначь его администратором</b> — без прав админа Telegram скрывает команды <code>track ...</code> и не даёт удалять статусы загрузки.</blockquote>`,
    ``,
    `<blockquote>${em('SPARKLES', p)} <b>Фишки</b>`,
    `• <b>Инлайн-режим:</b> введи <code>${inlineHint}</code> в любом чате`,
    `• <b>Ссылки:</b> отправь ссылку на трек YouTube / YouTube Music / SoundCloud`,
    `• <b>Текст песен:</b> кнопка «Текст» прямо под каждым треком`,
    `• <b>Молниеносный кэш:</b> популярные треки прилетают за 0.2 сек</blockquote>`,
  ].join('\n');
}

export function formatSearchingStatus(
  query: string,
  settings: BotSettings,
  stage: 'search' | 'download' = 'search'
): string {
  const p = settings.premiumEmojiEnabled;
  const q = escapeHtml(truncate(query, 64));
  if (stage === 'download') {
    return `${em('DOWNLOAD_CIRCLE', p)} Загружаю трек <b>«${q}»</b>…`;
  }
  return `${em('LOADING', p)} Ищу <b>«${q}»</b>…`;
}

export function formatTrackCaption(
  track: TrackDisplayInfo,
  style: CaptionStyle,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  const footer = settings.footerText.trim();

  if (style === 'minimal') {
    return footer ? `${em('TELEGRAM', p)} ${footer}` : '';
  }

  const artist = escapeHtml(truncate(track.artist || 'Unknown', 60));
  const title = escapeHtml(truncate(track.title || 'Track', 80));
  const dur = track.duration > 0 ? formatDuration(track.duration) : '—:—';

  if (style === 'compact') {
    const line1 = `${em('MUSIC', p)} <b>${artist}</b> — ${title} <code>${dur}</code>`;
    return footer ? `${line1}\n${em('TELEGRAM', p)} ${footer}` : line1;
  }

  // Rich sleek quote card (default)
  const qualityBadge = escapeHtml(track.quality || 'MP3');
  const sourceText = track.fromCache
    ? `${em('LIGHTNING', p)} <code>Instant</code>`
    : `${em('GLOBE', p)} <code>${escapeHtml(providerBadge(track.provider))}</code>`;
  const sizePart =
    track.fileSize && track.fileSize > 0 ? `  ·  <code>${formatBytes(track.fileSize)}</code>` : '';

  const lines = [
    `${em('AUDIOWAVE', p)} <b>${artist}</b> — ${title}`,
    `<blockquote>${em('CLOCK', p)} <code>${dur}</code>  ·  ${em('QUALITY_HD', p)} <code>${qualityBadge}</code>  ·  ${sourceText}${sizePart}</blockquote>`,
  ];

  if (footer) {
    lines.push(`${em('TELEGRAM', p)} ${footer}`);
  }

  return lines.join('\n');
}

export function formatSubGateMessage(
  user: TgUser,
  channels: RequiredChannel[],
  settings: BotSettings,
  pendingQuery?: string
): string {
  const p = settings.premiumEmojiEnabled;
  const mention = formatUserMention(user);
  const channelList = channels
    .map((ch) => `• <a href="${escapeHtml(ch.invite_url)}"><b>${escapeHtml(ch.title)}</b></a>`)
    .join('\n');

  const lines = [
    `${em('LOCK_STAR', p)} <b>Доступ к музыке без рекламы</b>`,
    ``,
    `${mention}, чтобы получать треки мгновенно и без рекламного спама, подпишись на ${channels.length === 1 ? 'наш канал' : 'каналы'}:`,
    ``,
    `<blockquote>${channelList}</blockquote>`,
  ];

  if (pendingQuery) {
    lines.push(
      `${em('MUSIC', p)} После проверки сразу отправлю: <b>«${escapeHtml(truncate(pendingQuery, 50))}»</b>`
    );
  }

  lines.push(``, `${em('CHECK', p)} Нажми кнопку ниже и затем <b>«Проверить подписку»</b>`);

  return lines.join('\n');
}

export function formatSearchPicker(
  query: string,
  items: Array<{ title: string; artist: string; duration: number; provider: string }>,
  page: number,
  perPage: number,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  const totalPages = Math.max(1, Math.ceil(items.length / perPage));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const start = safePage * perPage;
  const slice = items.slice(start, start + perPage);

  const rows = slice.map((item, idx) => {
    const num = start + idx + 1;
    const artist = escapeHtml(truncate(item.artist, 28));
    const title = escapeHtml(truncate(item.title, 36));
    const dur = item.duration > 0 ? formatDuration(item.duration) : '—:—';
    return `<b>${num}.</b> ${artist} — <b>${title}</b> <code>${dur}</code>`;
  });

  return [
    `${em('SEARCH', p)} <b>Результаты:</b> «${escapeHtml(truncate(query, 48))}»`,
    ``,
    `<blockquote>${rows.join('\n')}</blockquote>`,
    `${em('LIST', p)} Страница <b>${safePage + 1}/${totalPages}</b> · Найдено: <b>${items.length}</b>`,
  ].join('\n');
}

export function formatNotFound(query: string, settings: BotSettings): string {
  const p = settings.premiumEmojiEnabled;
  return [
    `${em('CROSS', p)} <b>Трек не найден</b>`,
    ``,
    `<blockquote>По запросу <code>${escapeHtml(truncate(query, 64))}</code> ничего не нашлось.</blockquote>`,
    `${em('INFO', p)} Попробуй указать <b>Исполнитель — Название</b> или проверить опечатки.`,
  ].join('\n');
}

export function formatDownloadError(query: string, settings: BotSettings): string {
  const p = settings.premiumEmojiEnabled;
  return [
    `${em('WARNING', p)} <b>Не удалось загрузить аудио</b>`,
    ``,
    `<blockquote>Источники временно не отдали файл для <code>${escapeHtml(truncate(query, 64))}</code>. Попробуй через пару секунд или выбери другую версию через <code>поиск</code>.</blockquote>`,
  ].join('\n');
}

export function formatRateLimitMessage(secondsLeft: number, settings: BotSettings): string {
  const p = settings.premiumEmojiEnabled;
  return `${em('TIMER', p)} Подожди <b>${secondsLeft} сек.</b> перед следующим запросом.`;
}

export function formatMaintenanceMessage(settings: BotSettings): string {
  const p = settings.premiumEmojiEnabled;
  return [
    `${em('SHIELD_WARN', p)} <b>Техническое обслуживание</b>`,
    ``,
    `<blockquote>${escapeHtml(settings.maintenanceMessage)}</blockquote>`,
  ].join('\n');
}

export function formatBannedMessage(settings: BotSettings): string {
  const p = settings.premiumEmojiEnabled;
  return `${em('USER_BAN', p)} Доступ к боту ограничен администратором.`;
}

export function formatLyricsMessage(
  artist: string,
  title: string,
  lyrics: string,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  const trimmed = truncate(lyrics.trim(), 3400);
  return [
    `${em('QUOTE_TEXT', p)} <b>Текст трека</b>`,
    `${em('MUSIC', p)} <b>${escapeHtml(artist)}</b> — ${escapeHtml(title)}`,
    ``,
    `<blockquote expandable>${escapeHtml(trimmed)}</blockquote>`,
  ].join('\n');
}

export function formatTopTracksMessage(
  tracks: TrackCacheRecord[],
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  if (tracks.length === 0) {
    return [
      `${em('CHART_UP', p)} <b>Топ треков</b>`,
      ``,
      `<blockquote>Пока пусто — закажи первый трек командой <code>track название</code>!</blockquote>`,
    ].join('\n');
  }

  const lines = tracks.map((t, i) => {
    const dur = t.duration > 0 ? formatDuration(t.duration) : '—:—';
    return `<b>${i + 1}.</b> ${escapeHtml(truncate(t.artist, 26))} — <b>${escapeHtml(truncate(t.title, 34))}</b> <code>${dur}</code> · ${em('DOWNLOAD', p)}${formatNumber(t.hits)}`;
  });

  return [
    `${em('CHART_UP', p)} <b>Топ треков DROPIT</b>`,
    ``,
    `<blockquote>${lines.join('\n')}</blockquote>`,
    `${em('LIGHTNING', p)} Нажми на номер ниже — трек прилетит мгновенно из кэша.`,
  ].join('\n');
}

export function formatFavoritesMessage(
  favs: FavoriteRecord[],
  total: number,
  page: number,
  perPage: number,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  if (favs.length === 0) {
    return [
      `${em('BOOKMARK', p)} <b>Твоё избранное</b>`,
      ``,
      `<blockquote>Здесь пока пусто. Нажимай кнопку <b>«В избранное»</b> под любым треком, чтобы сохранить его для мгновенного доступа!</blockquote>`,
    ].join('\n');
  }

  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const start = page * perPage;
  const lines = favs.map((f, i) => {
    const dur = f.duration > 0 ? formatDuration(f.duration) : '—:—';
    return `<b>${start + i + 1}.</b> ${escapeHtml(truncate(f.artist, 26))} — <b>${escapeHtml(truncate(f.title, 34))}</b> <code>${dur}</code>`;
  });

  return [
    `${em('BOOKMARK', p)} <b>Твоё избранное</b> · <b>${total}</b>`,
    ``,
    `<blockquote>${lines.join('\n')}</blockquote>`,
    `${em('LIST', p)} Страница <b>${page + 1}/${totalPages}</b> · Нажми номер, чтобы получить трек.`,
  ].join('\n');
}

export function formatHistoryMessage(
  rows: Array<{ track_title: string; track_artist: string; provider: string; created_at: number }>,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  if (rows.length === 0) {
    return [
      `${em('RECENT', p)} <b>История прослушиваний</b>`,
      ``,
      `<blockquote>Ты ещё не искал треки. Отправь название песни, чтобы начать!</blockquote>`,
    ].join('\n');
  }

  const lines = rows.map(
    (r, i) =>
      `<b>${i + 1}.</b> ${escapeHtml(truncate(r.track_artist, 26))} — <b>${escapeHtml(truncate(r.track_title, 34))}</b>`
  );

  return [
    `${em('RECENT', p)} <b>Последние треки</b>`,
    ``,
    `<blockquote>${lines.join('\n')}</blockquote>`,
  ].join('\n');
}

export function formatProfileMessage(
  user: UserRecord,
  favCount: number,
  settings: BotSettings
): string {
  const p = settings.premiumEmojiEnabled;
  const role = user.is_admin
    ? `${em('CROWN', p)} Администратор`
    : user.is_vip
      ? `${em('STAR', p)} VIP`
      : `${em('PROFILE', p)} Пользователь`;
  const sub = user.is_subscribed
    ? `${em('VERIFY', p)} Активна`
    : `${em('LOCK_CLOSED', p)} Не подтверждена`;
  const mode = (user.preferred_mode ?? settings.defaultDmMode) === 'instant' ? 'Мгновенный дроп' : 'Список выбора';

  return [
    `${em('PROFILE_ONLINE', p)} <b>Профиль · ${escapeHtml(user.first_name)}</b>`,
    ``,
    `<blockquote><b>ID:</b> <code>${user.id}</code>`,
    `<b>Статус:</b> ${role}`,
    `<b>Подписка:</b> ${sub}`,
    `${em('DOWNLOAD', p)} <b>Скачано треков:</b> <b>${formatNumber(user.downloads_count)}</b>`,
    `${em('SEARCH', p)} <b>Поисков:</b> <b>${formatNumber(user.searches_count)}</b>`,
    `${em('BOOKMARK', p)} <b>В избранном:</b> <b>${formatNumber(favCount)}</b>`,
    `${em('SLIDERS', p)} <b>Режим:</b> ${mode}`,
    `${em('CLOCK', p)} <b>С нами с:</b> ${formatTimestamp(user.first_seen_at)}</blockquote>`,
  ].join('\n');
}

export function formatUserSettingsMessage(user: UserRecord, settings: BotSettings): string {
  const p = settings.premiumEmojiEnabled;
  const mode = user.preferred_mode ?? settings.defaultDmMode;
  const cap = user.caption_style ?? settings.defaultCaptionStyle;
  const qualMap: Record<string, string> = {
    auto: 'Авто (рекомендуется)',
    hd: 'HD (макс. битрейт)',
    sd: 'SD (быстрая загрузка)',
  };
  const capMap: Record<string, string> = {
    rich: 'Премиум-карточка',
    compact: 'Компактный',
    minimal: 'Минимал',
  };

  return [
    `${em('SETTINGS_IOS', p)} <b>Персональные настройки</b>`,
    ``,
    `<blockquote>${em('LIGHTNING', p)} <b>Режим поиска:</b> ${mode === 'instant' ? 'Мгновенный дроп' : 'Список выбора'}`,
    `${em('QUALITY_AUTO', p)} <b>Качество аудио:</b> ${qualMap[user.preferred_quality] ?? 'Авто'}`,
    `${em('QUOTE_TEXT', p)} <b>Стиль подписи:</b> ${capMap[cap] ?? 'Премиум-карточка'}</blockquote>`,
    `Нажми на параметр ниже, чтобы переключить.`,
  ].join('\n');
}

export function formatChatSettingsMessage(chat: ChatRecord, settings: BotSettings): string {
  const p = settings.premiumEmojiEnabled;
  const mode = chat.delivery_mode ?? settings.defaultGroupMode;
  const cap = chat.caption_style ?? settings.defaultCaptionStyle;
  const capMap: Record<string, string> = {
    rich: 'Премиум-карточка',
    compact: 'Компактный',
    minimal: 'Минимал',
  };

  return [
    `${em('SETTINGS', p)} <b>Настройки чата · ${escapeHtml(truncate(chat.title, 40))}</b>`,
    ``,
    `<blockquote>${em('LIGHTNING', p)} <b>Режим:</b> ${mode === 'instant' ? 'Мгновенный дроп (сразу аудио)' : 'Список выбора'}`,
    `${em('QUOTE_TEXT', p)} <b>Подпись:</b> ${capMap[cap] ?? 'Премиум-карточка'}`,
    `${em('COMMANDS', p)} <b>Триггер «track / трек»:</b> ${chat.keyword_trigger ? 'Вкл' : 'Только /track'}`,
    `${em('TRASH', p)} <b>Автоудаление статуса «Ищу…»:</b> ${chat.auto_delete_search ? 'Вкл' : 'Выкл'}`,
    `${em('DOWNLOAD', p)} <b>Треков отправлено в чат:</b> <b>${formatNumber(chat.downloads_count)}</b></blockquote>`,
  ].join('\n');
}
