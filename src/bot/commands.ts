import { getBotName, getDefaultChannelConfig } from '../config';
import type { Repository } from '../db/repository';
import type { TelegramApi } from '../telegram/api';
import { escapeHtml, parseTrackTrigger } from '../telegram/helpers';
import type {
  AudioQuality,
  BotSettings,
  CaptionStyle,
  ChatRecord,
  DeliveryMode,
  Env,
  TgCallbackQuery,
  TgChat,
  TgChatMemberUpdated,
  TgMessage,
  TgUser,
  UserRecord,
} from '../types';
import { em } from '../ui/emoji';
import {
  formatAddToChatGuide,
  formatBannedMessage,
  formatChatSettingsMessage,
  formatFavoritesMessage,
  formatGroupWelcome,
  formatHelpMessage,
  formatHistoryMessage,
  formatMaintenanceMessage,
  formatProfileMessage,
  formatRateLimitMessage,
  formatSearchPicker,
  formatTopTracksMessage,
  formatUserSettingsMessage,
  formatWelcomeDm,
} from '../ui/formatters';
import {
  buildAddToChatGuideKeyboard,
  buildChatSettingsKeyboard,
  buildGroupWelcomeKeyboard,
  buildQuickNumberKeyboard,
  buildSearchPickerKeyboard,
  buildTrackActionsKeyboard,
  buildUserSettingsKeyboard,
  buildWelcomeKeyboard,
} from '../ui/keyboards';
import { EPHEMERAL_PICKER_TTL_SEC, scheduleEphemeralMessage } from './cleanup';
import { checkUserSubscription, sendSubscriptionGate } from './subscription';
import {
  deliverInstantTrack,
  deliverSessionTrack,
  handleLyricsButton,
  openSearchPicker,
  sendCachedTrack,
  type DeliveryContext,
} from './trackDelivery';

const FAVS_PER_PAGE = 8;

async function isGroupChatAdmin(
  api: TelegramApi,
  chatId: number,
  userId: number,
  isBotAdmin: boolean
): Promise<boolean> {
  if (isBotAdmin) return true;
  try {
    const member = await api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch {
    return false;
  }
}

async function getPrimaryChannelUrl(repo: Repository, env: Env): Promise<string> {
  const channels = await repo.listRequiredChannels(true);
  if (channels.length > 0) return channels[0].invite_url;
  return getDefaultChannelConfig(env).url;
}

export async function handleMyChatMember(
  api: TelegramApi,
  repo: Repository,
  settings: BotSettings,
  env: Env,
  update: TgChatMemberUpdated
): Promise<void> {
  if (update.chat.type === 'private') return;

  const newStatus = update.new_chat_member.status;
  const oldStatus = update.old_chat_member.status;
  const joined =
    (newStatus === 'member' || newStatus === 'administrator') &&
    (oldStatus === 'left' || oldStatus === 'kicked');
  const removed = newStatus === 'left' || newStatus === 'kicked';

  if (removed) {
    await repo.setChatActive(update.chat.id, false);
    return;
  }

  await repo.upsertChat(update.chat, update.from.id);

  if (joined) {
    const me = await api.getMe().catch(() => null);
    const channelUrl = await getPrimaryChannelUrl(repo, env);
    const isBotAdmin = newStatus === 'administrator';
    try {
      await api.sendMessage({
        chat_id: update.chat.id,
        text: formatGroupWelcome(getBotName(env), me?.username, settings, isBotAdmin),
        reply_markup: buildGroupWelcomeKeyboard(channelUrl, settings),
      });
    } catch {
      // Bot might lack send permissions right away
    }
  }
}

export interface MessageActorContext {
  actor: TgUser;
  isAnonymousGroupAdmin: boolean;
  senderChat?: TgChat;
}

export async function handleUserMessage(
  api: TelegramApi,
  repo: Repository,
  settings: BotSettings,
  env: Env,
  msg: TgMessage,
  user: UserRecord,
  chatRecord: ChatRecord | null,
  actorCtx?: MessageActorContext
): Promise<void> {
  const text = (msg.text || '').trim();
  if (!text) return;

  const actor: TgUser = actorCtx?.actor ?? msg.from ?? { id: msg.chat.id, first_name: msg.chat.title || 'User' };
  const isAnonymousGroupAdmin = actorCtx?.isAnonymousGroupAdmin ?? false;
  const senderChat = actorCtx?.senderChat ?? msg.sender_chat;
  const isPrivate = msg.chat.type === 'private';
  const isAdmin = user.is_admin === 1;

  // Global ban & maintenance guards
  if (user.is_banned === 1 && !isAdmin) {
    if (isPrivate) {
      await api.sendMessage({ chat_id: msg.chat.id, text: formatBannedMessage(settings) });
    }
    return;
  }

  if (settings.maintenanceMode && !isAdmin) {
    if (isPrivate || text.startsWith('/')) {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: formatMaintenanceMessage(settings),
      });
    }
    return;
  }

  // Disabled group chat guard
  if (!isPrivate && chatRecord && chatRecord.is_enabled === 0 && !isAdmin && !isAnonymousGroupAdmin) {
    return;
  }

  const me = await api.getMe().catch(() => null);
  const botName = getBotName(env);
  const channelUrl = await getPrimaryChannelUrl(repo, env);

  // Parse slash command
  const cmdMatch = text.match(/^\/([a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?(?:\s+([\s\S]+))?$/);
  if (cmdMatch) {
    const cmd = cmdMatch[1].toLowerCase();
    const targetBot = cmdMatch[2]?.toLowerCase();
    const arg = (cmdMatch[3] || '').trim();

    if (targetBot && me?.username && targetBot !== me.username.toLowerCase()) {
      return;
    }

    if (cmd === 'start') {
      // Deep-link support: /start q_<query> or /start sub
      if (isPrivate && arg === 'sub') {
        const sub = await checkUserSubscription(api, repo, user, settings, { bypassCache: true });
        if (!sub.allowed) {
          await sendSubscriptionGate({
            api,
            repo,
            chatId: msg.chat.id,
            user: actor,
            missingChannels: sub.missingChannels,
            actionType: 'track',
            payload: '',
            settings,
          });
          return;
        }
      } else if (isPrivate && arg.startsWith('q_')) {
        const decoded = decodeURIComponent(arg.slice(2)).trim();
        if (decoded) {
          await executeTrackRequest({
            api,
            repo,
            settings,
            user,
            actor,
            isAnonymousGroupAdmin,
            senderChat,
            chatRecord,
            msg,
            kind: 'track',
            query: decoded,
          });
          return;
        }
      }

      if (isPrivate) {
        await api.sendMessage({
          chat_id: msg.chat.id,
          text: formatWelcomeDm(botName, actor, settings, isAdmin),
          reply_markup: buildWelcomeKeyboard(me?.username, channelUrl, settings, isAdmin),
        });
      } else {
        await api.sendMessage({
          chat_id: msg.chat.id,
          text: formatGroupWelcome(botName, me?.username, settings),
          reply_markup: buildGroupWelcomeKeyboard(channelUrl, settings),
          ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
        });
      }
      return;
    }

    if (cmd === 'help') {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: formatHelpMessage(botName, me?.username, settings),
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      return;
    }

    if (cmd === 'top') {
      const top = await repo.getTopTracks(10);
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: formatTopTracksMessage(top, settings),
        reply_markup:
          top.length > 0 ? buildQuickNumberKeyboard('top:p', top.length, settings) : undefined,
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      return;
    }

    if (cmd === 'fav' || cmd === 'favorites') {
      const [favs, total] = await Promise.all([
        repo.listFavorites(user.id, FAVS_PER_PAGE, 0),
        repo.countFavorites(user.id),
      ]);
      const totalPages = Math.max(1, Math.ceil(total / FAVS_PER_PAGE));
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: formatFavoritesMessage(favs, total, 0, FAVS_PER_PAGE, settings),
        reply_markup:
          favs.length > 0
            ? buildQuickNumberKeyboard('fav:p:0', favs.length, settings, {
                page: 0,
                totalPages,
                pagePrefix: 'u:fav',
              })
            : undefined,
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      return;
    }

    if (cmd === 'history') {
      const rows = await repo.getUserHistory(user.id, 10);
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: formatHistoryMessage(rows, settings),
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      return;
    }

    if (cmd === 'profile') {
      const favCount = await repo.countFavorites(user.id);
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: formatProfileMessage(user, favCount, settings),
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      return;
    }

    if (cmd === 'settings') {
      if (isPrivate) {
        await api.sendMessage({
          chat_id: msg.chat.id,
          text: formatUserSettingsMessage(user, settings),
          reply_markup: buildUserSettingsKeyboard(user, settings),
        });
      } else if (chatRecord) {
        const canEdit =
          isAnonymousGroupAdmin || (await isGroupChatAdmin(api, msg.chat.id, user.id, isAdmin));
        if (!canEdit) {
          const p = settings.premiumEmojiEnabled;
          await api.sendMessage({
            chat_id: msg.chat.id,
            text: `${em('LOCK_CLOSED', p)} Настройки чата доступны только администраторам группы.`,
            reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
            ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
          });
          return;
        }
        await api.sendMessage({
          chat_id: msg.chat.id,
          text: formatChatSettingsMessage(chatRecord, settings),
          reply_markup: buildChatSettingsKeyboard(chatRecord, settings),
          ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
        });
      }
      return;
    }

    // Empty /track or /search hint
    if (['track', 't', 'search', 'find', 'music', 'drop'].includes(cmd) && !arg) {
      const p = settings.premiumEmojiEnabled;
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: `${em('MUSIC', p)} Укажи название трека, например:\n<code>track Kordhell - Murder In My Mind</code>`,
        reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      return;
    }
  }

  // Check track/search trigger (e.g. `track Kordhell`, `трек Ogryzek`, `поиск ...`, `/track ...`, or DM plain text)
  const allowKw =
    settings.allowKeywordTrigger && (isPrivate || (chatRecord?.keyword_trigger ?? 1) === 1);
  const trigger = parseTrackTrigger(text, {
    isPrivate,
    botUsername: me?.username,
    allowKeywordTrigger: allowKw,
  });

  if (!trigger) return;

  await executeTrackRequest({
    api,
    repo,
    settings,
    user,
    actor,
    isAnonymousGroupAdmin,
    senderChat,
    chatRecord,
    msg,
    kind: trigger.kind,
    query: trigger.query,
  });
}

async function executeTrackRequest(params: {
  api: TelegramApi;
  repo: Repository;
  settings: BotSettings;
  user: UserRecord;
  actor: TgUser;
  isAnonymousGroupAdmin: boolean;
  senderChat?: TgChat;
  chatRecord: ChatRecord | null;
  msg: TgMessage;
  kind: 'track' | 'search' | 'url';
  query: string;
}): Promise<void> {
  const {
    api,
    repo,
    settings,
    user,
    actor,
    isAnonymousGroupAdmin,
    senderChat,
    chatRecord,
    msg,
    kind,
    query,
  } = params;
  const isPrivate = msg.chat.type === 'private';

  // Rate limit for regular users
  if (
    !isAnonymousGroupAdmin &&
    user.is_admin === 0 &&
    user.is_vip === 0 &&
    settings.rateLimitSeconds > 0
  ) {
    const waitSec = await repo.checkRateLimit(user.id, settings.rateLimitSeconds);
    if (waitSec > 0) {
      await api.sendMessage({
        chat_id: msg.chat.id,
        text: formatRateLimitMessage(waitSec, settings),
        reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      return;
    }
  }

  // Mandatory subscription gate
  const sub = await checkUserSubscription(api, repo, user, settings, {
    isAnonymousGroupAdmin,
    senderChat,
  });
  if (!sub.allowed) {
    await sendSubscriptionGate({
      api,
      repo,
      chatId: msg.chat.id,
      replyToMsgId: msg.message_id,
      messageThreadId: msg.message_thread_id,
      user: actor,
      missingChannels: sub.missingChannels,
      actionType: kind === 'search' ? 'search' : 'track',
      payload: query,
      displayQuery: query,
      settings,
    });
    return;
  }

  const deliveryCtx: DeliveryContext = {
    api,
    repo,
    settings,
    user,
    chatId: msg.chat.id,
    chatType: msg.chat.type,
    chatRecord,
    replyToMsgId: isPrivate ? undefined : msg.message_id,
    messageThreadId: msg.message_thread_id,
  };

  if (kind === 'search') {
    await openSearchPicker(deliveryCtx, query);
    return;
  }

  if (kind === 'url') {
    await deliverInstantTrack(deliveryCtx, query);
    return;
  }

  // Respect effective delivery mode (Instant Drop vs Search Picker)
  const effectiveMode: DeliveryMode = isPrivate
    ? user.preferred_mode ?? settings.defaultDmMode
    : chatRecord?.delivery_mode ?? settings.defaultGroupMode;

  if (effectiveMode === 'picker') {
    await openSearchPicker(deliveryCtx, query);
  } else {
    await deliverInstantTrack(deliveryCtx, query);
  }
}

/**
 * Handles all non-admin inline button callbacks (sub check, search picker, favorites, lyrics, settings, menus).
 */
export async function handleUserCallback(
  api: TelegramApi,
  repo: Repository,
  settings: BotSettings,
  env: Env,
  cb: TgCallbackQuery,
  user: UserRecord,
  chatRecord: ChatRecord | null
): Promise<void> {
  const data = cb.data || '';
  const msg = cb.message;
  if (!msg) {
    await api.answerCallbackQuery(cb.id);
    return;
  }

  const chatId = msg.chat.id;
  const isPrivate = msg.chat.type === 'private';
  const isAdmin = user.is_admin === 1;
  const p = settings.premiumEmojiEnabled;

  if (user.is_banned === 1 && !isAdmin) {
    await api.answerCallbackQuery(cb.id, { text: 'Доступ ограничен', show_alert: true });
    return;
  }

  // Close / delete helper message
  if (data === 'ui:close') {
    await api.answerCallbackQuery(cb.id);
    await api.deleteMessage(chatId, msg.message_id);
    return;
  }

  // Mandatory subscription re-check button (`sub:chk:<pendingId>`)
  if (data.startsWith('sub:chk:')) {
    const pendingId = data.slice('sub:chk:'.length);
    const sub = await checkUserSubscription(api, repo, user, settings, { bypassCache: true });

    if (!sub.allowed) {
      await api.answerCallbackQuery(cb.id, {
        text: 'Подписка ещё не найдена! Подпишись на канал и нажми кнопку снова.',
        show_alert: true,
      });
      return;
    }

    await api.answerCallbackQuery(cb.id, { text: 'Подписка подтверждена! Отправляю трек…' });
    await api.deleteMessage(chatId, msg.message_id);

    const pending = await repo.consumePendingAction(pendingId);
    if (!pending || !pending.payload) {
      await api.sendMessage({
        chat_id: chatId,
        text: `${em('LOCK_OPEN', p)} <b>Подписка подтверждена!</b> Теперь просто напиши <code>track название</code>.`,
      });
      return;
    }

    const deliveryCtx: DeliveryContext = {
      api,
      repo,
      settings,
      user,
      chatId: pending.chat_id,
      chatType: msg.chat.type,
      chatRecord,
      replyToMsgId: pending.reply_to_msg_id ?? undefined,
      messageThreadId: msg.message_thread_id,
    };

    if (pending.action_type === 'search') {
      await openSearchPicker(deliveryCtx, pending.payload);
    } else if (pending.action_type === 'pick') {
      const [sid, idxStr] = pending.payload.split(':');
      await deliverSessionTrack(deliveryCtx, sid, Number.parseInt(idxStr, 10));
    } else {
      await deliverInstantTrack(deliveryCtx, pending.payload);
    }
    return;
  }

  // Navigation menu callbacks in DM/group
  if (data === 'u:home') {
    const me = await api.getMe().catch(() => null);
    const channelUrl = await getPrimaryChannelUrl(repo, env);
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatWelcomeDm(getBotName(env), cb.from, settings, isAdmin),
      reply_markup: buildWelcomeKeyboard(me?.username, channelUrl, settings, isAdmin),
    });
    return;
  }

  if (data === 'u:add_guide') {
    const me = await api.getMe().catch(() => null);
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatAddToChatGuide(getBotName(env), me?.username, settings),
      reply_markup: buildAddToChatGuideKeyboard(me?.username, settings),
    });
    return;
  }

  if (data === 'u:help') {
    const me = await api.getMe().catch(() => null);
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatHelpMessage(getBotName(env), me?.username, settings),
      reply_markup: isPrivate
        ? {
            inline_keyboard: [
              [
                {
                  text: 'Назад в меню',
                  callback_data: 'u:home',
                },
              ],
            ],
          }
        : undefined,
    });
    return;
  }

  if (data === 'u:top') {
    const top = await repo.getTopTracks(10);
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatTopTracksMessage(top, settings),
      reply_markup:
        top.length > 0 ? buildQuickNumberKeyboard('top:p', top.length, settings) : undefined,
    });
    return;
  }

  if (data.startsWith('top:p:')) {
    const idx = Number.parseInt(data.slice('top:p:'.length), 10);
    const top = await repo.getTopTracks(10);
    const item = top[idx];
    if (!item) {
      await api.answerCallbackQuery(cb.id, { text: 'Трек не найден' });
      return;
    }

    const sub = await checkUserSubscription(api, repo, user, settings);
    if (!sub.allowed) {
      await api.answerCallbackQuery(cb.id, { text: 'Нужна подписка на канал', show_alert: true });
      await sendSubscriptionGate({
        api,
        repo,
        chatId,
        user: cb.from,
        missingChannels: sub.missingChannels,
        actionType: 'track',
        payload: `${item.artist} - ${item.title}`,
        displayQuery: `${item.artist} — ${item.title}`,
        settings,
      });
      return;
    }

    await api.answerCallbackQuery(cb.id, { text: `Отправляю ${item.title}…` });
    await sendCachedTrack(
      {
        api,
        repo,
        settings,
        user,
        chatId,
        chatType: msg.chat.type,
        chatRecord,
        messageThreadId: msg.message_thread_id,
      },
      item
    );
    return;
  }

  if (data.startsWith('u:fav:')) {
    const page = Math.max(0, Number.parseInt(data.slice('u:fav:'.length), 10) || 0);
    const [favs, total] = await Promise.all([
      repo.listFavorites(user.id, FAVS_PER_PAGE, page * FAVS_PER_PAGE),
      repo.countFavorites(user.id),
    ]);
    const totalPages = Math.max(1, Math.ceil(total / FAVS_PER_PAGE));
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatFavoritesMessage(favs, total, page, FAVS_PER_PAGE, settings),
      reply_markup: buildQuickNumberKeyboard(`fav:p:${page}`, favs.length, settings, {
        page,
        totalPages,
        pagePrefix: 'u:fav',
      }),
    });
    return;
  }

  if (data.startsWith('fav:p:')) {
    const parts = data.split(':');
    const page = Number.parseInt(parts[2] || '0', 10) || 0;
    const idx = Number.parseInt(parts[3] || '0', 10) || 0;
    const favs = await repo.listFavorites(user.id, FAVS_PER_PAGE, page * FAVS_PER_PAGE);
    const fav = favs[idx];
    if (!fav) {
      await api.answerCallbackQuery(cb.id, { text: 'Трек не найден' });
      return;
    }
    await api.answerCallbackQuery(cb.id, { text: `Отправляю ${fav.title}…` });
    const cached = await repo.getCachedTrackByKey(fav.cache_key);
    if (cached) {
      await sendCachedTrack(
        {
          api,
          repo,
          settings,
          user,
          chatId,
          chatType: msg.chat.type,
          chatRecord,
          messageThreadId: msg.message_thread_id,
        },
        cached
      );
    } else {
      await api.sendAudio({
        chat_id: chatId,
        audio: fav.file_id,
        performer: fav.artist,
        title: fav.title,
        duration: fav.duration || undefined,
      });
    }
    return;
  }

  if (data.startsWith('fav:t:')) {
    const cacheKey = data.slice('fav:t:'.length);
    const track = await repo.getCachedTrackByKey(cacheKey);
    if (!track) {
      await api.answerCallbackQuery(cb.id, { text: 'Трек больше не в кэше' });
      return;
    }
    const added = await repo.toggleFavorite(user.id, {
      cacheKey: track.cache_key,
      title: track.title,
      artist: track.artist,
      duration: track.duration,
      fileId: track.file_id,
    });
    await api.answerCallbackQuery(cb.id, {
      text: added ? 'Добавлено в избранное' : 'Удалено из избранного',
    });

    // Update button state in DM (avoid flipping shared button label for everyone in groups)
    if (isPrivate) {
      await api.editMessageReplyMarkup(
        chatId,
        msg.message_id,
        buildTrackActionsKeyboard({
          cacheKeyHash: track.cache_key.slice(0, 48),
          shareQuery: `${track.artist} ${track.title}`,
          isFavorite: added,
          showLyrics: true,
          settings,
        })
      );
    }
    return;
  }

  if (data.startsWith('lyr:')) {
    const cacheKey = data.slice('lyr:'.length);
    await handleLyricsButton(
      {
        api,
        repo,
        settings,
        user,
        chatId,
        chatType: msg.chat.type,
        chatRecord,
        replyToMsgId: msg.message_id,
        messageThreadId: msg.message_thread_id,
      },
      cacheKey,
      cb.id
    );
    return;
  }

  if (data === 'u:hist') {
    const rows = await repo.getUserHistory(user.id, 10);
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatHistoryMessage(rows, settings),
      reply_markup: {
        inline_keyboard: [[{ text: 'В меню', callback_data: 'u:home' }]],
      },
    });
    return;
  }

  if (data === 'u:prof') {
    const favCount = await repo.countFavorites(user.id);
    await api.answerCallbackQuery(cb.id);
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatProfileMessage(user, favCount, settings),
      reply_markup: {
        inline_keyboard: [[{ text: 'В меню', callback_data: 'u:home' }]],
      },
    });
    return;
  }

  // User personal settings
  if (data === 'u:set' || data.startsWith('uset:')) {
    if (data === 'uset:mode') {
      const curr = user.preferred_mode ?? settings.defaultDmMode;
      const next: DeliveryMode = curr === 'instant' ? 'picker' : 'instant';
      await repo.updateUserPreferences(user.id, { preferred_mode: next });
      user.preferred_mode = next;
    } else if (data === 'uset:qual') {
      const order: AudioQuality[] = ['auto', 'hd', 'sd'];
      const next = order[(order.indexOf(user.preferred_quality) + 1) % order.length];
      await repo.updateUserPreferences(user.id, { preferred_quality: next });
      user.preferred_quality = next;
    } else if (data === 'uset:cap') {
      const order: CaptionStyle[] = ['rich', 'compact', 'minimal'];
      const curr = user.caption_style ?? settings.defaultCaptionStyle;
      const next = order[(order.indexOf(curr) + 1) % order.length];
      await repo.updateUserPreferences(user.id, { caption_style: next });
      user.caption_style = next;
    }

    await api.answerCallbackQuery(cb.id, { text: 'Сохранено' });
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatUserSettingsMessage(user, settings),
      reply_markup: buildUserSettingsKeyboard(user, settings),
    });
    return;
  }

  // Group chat settings (group admins only)
  if (data.startsWith('cset:')) {
    const [, field, targetChatStr] = data.split(':');
    const targetChatId = Number.parseInt(targetChatStr || '0', 10);
    const canEdit = await isGroupChatAdmin(api, targetChatId, user.id, isAdmin);
    if (!canEdit) {
      await api.answerCallbackQuery(cb.id, {
        text: 'Только администраторы чата могут менять настройки',
        show_alert: true,
      });
      return;
    }
    const targetChat = await repo.getChatById(targetChatId);
    if (!targetChat) {
      await api.answerCallbackQuery(cb.id, { text: 'Чат не найден' });
      return;
    }

    if (field === 'mode') {
      const curr = targetChat.delivery_mode ?? settings.defaultGroupMode;
      const next: DeliveryMode = curr === 'instant' ? 'picker' : 'instant';
      await repo.updateChatSettings(targetChatId, { delivery_mode: next });
      targetChat.delivery_mode = next;
    } else if (field === 'cap') {
      const order: CaptionStyle[] = ['rich', 'compact', 'minimal'];
      const curr = targetChat.caption_style ?? settings.defaultCaptionStyle;
      const next = order[(order.indexOf(curr) + 1) % order.length];
      await repo.updateChatSettings(targetChatId, { caption_style: next });
      targetChat.caption_style = next;
    } else if (field === 'kw') {
      const next = targetChat.keyword_trigger !== 1;
      await repo.updateChatSettings(targetChatId, { keyword_trigger: next });
      targetChat.keyword_trigger = next ? 1 : 0;
    } else if (field === 'del') {
      const next = targetChat.auto_delete_search !== 1;
      await repo.updateChatSettings(targetChatId, { auto_delete_search: next });
      targetChat.auto_delete_search = next ? 1 : 0;
    }

    await api.answerCallbackQuery(cb.id, { text: 'Настройки чата обновлены' });
    await api.editMessageText({
      chat_id: chatId,
      message_id: msg.message_id,
      text: formatChatSettingsMessage(targetChat, settings),
      reply_markup: buildChatSettingsKeyboard(targetChat, settings),
    });
    return;
  }

  // Search session actions: alternative versions (`s:alt:<cacheKey>`), open picker (`s:open:<id>:<page>`), paginate (`s:page:<id>:<page>`), pick (`s:pick:<id>:<idx>`)
  if (data.startsWith('s:alt:')) {
    const cacheKey = data.slice('s:alt:'.length);
    const track = await repo.getCachedTrackByKey(cacheKey);
    if (!track) {
      await api.answerCallbackQuery(cb.id, { text: 'Трек не найден' });
      return;
    }
    await api.answerCallbackQuery(cb.id, { text: 'Ищу другие версии…' });
    await openSearchPicker(
      {
        api,
        repo,
        settings,
        user,
        chatId,
        chatType: msg.chat.type,
        chatRecord,
        replyToMsgId: msg.message_id,
        messageThreadId: msg.message_thread_id,
      },
      `${track.artist} ${track.title}`
    );
    return;
  }

  if (data.startsWith('s:')) {
    const [, action, sessionId, numStr] = data.split(':');
    const num = Number.parseInt(numStr || '0', 10) || 0;
    const session = await repo.getSearchSession<{
      title: string;
      artist: string;
      duration: number;
      provider: string;
    }>(sessionId);

    if (!session) {
      await api.answerCallbackQuery(cb.id, {
        text: 'Список поиска устарел — сделай новый запрос',
        show_alert: true,
      });
      if (action === 'page' || action === 'pick') {
        await api.deleteMessage(chatId, msg.message_id);
        await repo.cancelScheduledDelete(chatId, msg.message_id);
      }
      return;
    }

    const perPage = settings.maxResultsPerPage;

    if (action === 'open') {
      await api.answerCallbackQuery(cb.id);
      const sent = await api.sendMessage({
        chat_id: chatId,
        text: formatSearchPicker(session.query, session.results, num, perPage, settings),
        reply_markup: buildSearchPickerKeyboard(sessionId, session.results.length, num, perPage, settings),
        ...(msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}),
      });
      await scheduleEphemeralMessage(api, repo, chatId, sent.message_id, {
        ttlSec: EPHEMERAL_PICKER_TTL_SEC,
        kind: 'picker',
        replacePrevious: true,
      });
      return;
    }

    if (action === 'page') {
      await api.answerCallbackQuery(cb.id);
      await api.editMessageText({
        chat_id: chatId,
        message_id: msg.message_id,
        text: formatSearchPicker(session.query, session.results, num, perPage, settings),
        reply_markup: buildSearchPickerKeyboard(sessionId, session.results.length, num, perPage, settings),
      });
      await repo.scheduleMessageDelete(chatId, msg.message_id, EPHEMERAL_PICKER_TTL_SEC, 'picker');
      return;
    }

    if (action === 'pick') {
      const sub = await checkUserSubscription(api, repo, user, settings);
      if (!sub.allowed) {
        await api.answerCallbackQuery(cb.id, { text: 'Нужна подписка на канал', show_alert: true });
        await sendSubscriptionGate({
          api,
          repo,
          chatId,
          messageThreadId: msg.message_thread_id,
          user: cb.from,
          missingChannels: sub.missingChannels,
          actionType: 'pick',
          payload: `${sessionId}:${num}`,
          displayQuery: session.results[num]
            ? `${session.results[num].artist} — ${session.results[num].title}`
            : session.query,
          settings,
        });
        return;
      }

      const chosen = session.results[num];
      await api.answerCallbackQuery(cb.id, {
        text: chosen ? `Загружаю ${escapeHtml(chosen.title).slice(0, 40)}…` : 'Загружаю…',
      });

      const delivered = await deliverSessionTrack(
        {
          api,
          repo,
          settings,
          user,
          chatId,
          chatType: msg.chat.type,
          chatRecord,
          messageThreadId: msg.message_thread_id,
        },
        sessionId,
        num
      );

      // In group chats, remove the search picker immediately after a track is sent so others can't spam the old buttons
      if (delivered && !isPrivate) {
        await api.deleteMessage(chatId, msg.message_id);
        await repo.cancelScheduledDelete(chatId, msg.message_id);
      }
      return;
    }
  }

  await api.answerCallbackQuery(cb.id);
}
