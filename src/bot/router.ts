import { nowSec } from '../config';
import { Repository } from '../db/repository';
import { ensureSchema } from '../db/schema';
import { getBotSettings } from '../db/settings';
import { TelegramApi } from '../telegram/api';
import type { Env, TgUpdate, TgUser, UserRecord } from '../types';
import {
  handleAdminCallback,
  handleAdminStateInput,
  openAdminPanel,
} from './admin/panel';
import {
  handleMyChatMember,
  handleUserCallback,
  handleUserMessage,
} from './commands';
import { purgeDueEphemeralMessages } from './cleanup';
import { handleInlineQuery } from './inline';

/** Telegram proxy bot ID for Anonymous Group Administrators */
const GROUP_ANONYMOUS_BOT_ID = 1087968824;
/** Telegram proxy bot ID for users posting as a Channel (Send As Channel) */
const CHANNEL_BOT_ID = 136817688;

function makeSyntheticSenderRecord(actor: TgUser): UserRecord {
  const ts = nowSec();
  return {
    id: actor.id,
    username: actor.username ?? null,
    first_name: actor.first_name,
    last_name: null,
    lang: null,
    is_banned: 0,
    is_vip: 0,
    is_admin: 0,
    is_subscribed: 0,
    sub_checked_at: 0,
    sub_converted_at: null,
    downloads_count: 0,
    searches_count: 0,
    preferred_mode: null,
    preferred_quality: 'auto',
    caption_style: null,
    is_active_dm: 0,
    first_seen_at: ts,
    last_seen_at: ts,
  };
}

/**
 * Central Telegram update dispatcher running inside Cloudflare Workers.
 */
export async function processUpdate(
  env: Env,
  update: TgUpdate,
  execCtx?: ExecutionContext
): Promise<void> {
  await ensureSchema(env);

  const api = new TelegramApi(env.BOT_TOKEN);
  const repo = new Repository(env.DB, env);
  const settings = await getBotSettings(env);

  // Opportunistically delete any expired (>60s) search pickers/notices in this chat
  const activeChatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
  if (activeChatId !== undefined) {
    const cleanupPromise = purgeDueEphemeralMessages(api, repo, activeChatId, 10);
    if (execCtx) execCtx.waitUntil(cleanupPromise);
    else await cleanupPromise;
  }

  try {
    // 1. Bot added/removed from a group chat
    if (update.my_chat_member) {
      await handleMyChatMember(api, repo, settings, env, update.my_chat_member);
      return;
    }

    // 2. Inline mode query (`@botname query`)
    if (update.inline_query) {
      await handleInlineQuery(api, repo, settings, update.inline_query);
      return;
    }

    // 3. Inline keyboard button callbacks
    if (update.callback_query) {
      const cb = update.callback_query;
      const isPrivate = cb.message?.chat.type === 'private';
      const user = await repo.upsertUser(cb.from, isPrivate);
      const chatRecord =
        cb.message && !isPrivate ? await repo.upsertChat(cb.message.chat) : null;

      if (cb.data?.startsWith('adm:')) {
        await handleAdminCallback({ api, repo, settings, env, cb, execCtx });
        return;
      }

      await handleUserCallback(api, repo, settings, env, cb, user, chatRecord);
      return;
    }

    // 4. Incoming chat messages
    const msg = update.message;
    if (!msg || msg.is_automatic_forward) return;

    const isAnonymousGroupAdmin =
      (msg.sender_chat !== undefined && msg.sender_chat.id === msg.chat.id) ||
      msg.from?.id === GROUP_ANONYMOUS_BOT_ID;
    const isChannelSender =
      (msg.sender_chat !== undefined && msg.sender_chat.id !== msg.chat.id) ||
      msg.from?.id === CHANNEL_BOT_ID;
    const isSenderChatPost = isAnonymousGroupAdmin || isChannelSender;

    // Ignore ordinary third-party bots, but allow Telegram's Anonymous Admin & Send-as-Channel proxies
    if (!isSenderChatPost && (!msg.from || msg.from.is_bot)) return;

    const isPrivate = msg.chat.type === 'private';
    const actor: TgUser = isSenderChatPost
      ? {
          id: msg.sender_chat?.id ?? msg.chat.id,
          is_bot: false,
          first_name:
            msg.author_signature ||
            msg.sender_chat?.title ||
            msg.chat.title ||
            'Admin',
          username: msg.sender_chat?.username,
        }
      : msg.from!;

    const user = isSenderChatPost
      ? makeSyntheticSenderRecord(actor)
      : await repo.upsertUser(actor, isPrivate);
    const chatRecord = !isPrivate ? await repo.upsertChat(msg.chat) : null;

    // Check `/admin` command (only for real Telegram user accounts)
    const text = (msg.text || '').trim();
    if (!isSenderChatPost && /^\/admin(?:@[a-zA-Z0-9_]+)?(?:\s.*)?$/i.test(text)) {
      const isAdm = await repo.isAdmin(actor.id);
      if (isAdm) {
        if (!isPrivate) {
          const me = await api.getMe().catch(() => null);
          await api.sendMessage({
            chat_id: msg.chat.id,
            text: me?.username
              ? `Админ-панель открывается в личных сообщениях: @${me.username}`
              : 'Открой админ-панель в личных сообщениях бота.',
            reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
          });
        } else {
          await repo.clearAdminState(actor.id);
          await openAdminPanel(api, repo, settings, env, msg.chat.id);
        }
      }
      return;
    }

    // Check active Admin FSM input state in DM
    if (isPrivate && !isSenderChatPost && (await repo.isAdmin(actor.id))) {
      const consumed = await handleAdminStateInput(api, repo, settings, env, msg);
      if (consumed) return;
    }

    await handleUserMessage(api, repo, settings, env, msg, user, chatRecord, {
      actor,
      isAnonymousGroupAdmin,
      senderChat: msg.sender_chat,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await repo.logError('router', `Update ${update.update_id} failed`, message);
  }
}
