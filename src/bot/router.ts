import { Repository } from '../db/repository';
import { ensureSchema } from '../db/schema';
import { getBotSettings } from '../db/settings';
import { TelegramApi } from '../telegram/api';
import type { Env, TgUpdate } from '../types';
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
import { handleInlineQuery } from './inline';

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
    if (!msg || !msg.from || msg.from.is_bot) return;

    const isPrivate = msg.chat.type === 'private';
    const user = await repo.upsertUser(msg.from, isPrivate);
    const chatRecord = !isPrivate ? await repo.upsertChat(msg.chat) : null;

    // Check `/admin` command
    const text = (msg.text || '').trim();
    if (/^\/admin(?:@[a-zA-Z0-9_]+)?(?:\s.*)?$/i.test(text)) {
      const isAdm = await repo.isAdmin(msg.from.id);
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
          await repo.clearAdminState(msg.from.id);
          await openAdminPanel(api, repo, settings, env, msg.chat.id);
        }
      }
      return;
    }

    // Check active Admin FSM input state in DM
    if (isPrivate && (await repo.isAdmin(msg.from.id))) {
      const consumed = await handleAdminStateInput(api, repo, settings, env, msg);
      if (consumed) return;
    }

    await handleUserMessage(api, repo, settings, env, msg, user, chatRecord);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await repo.logError('router', `Update ${update.update_id} failed`, message);
  }
}
