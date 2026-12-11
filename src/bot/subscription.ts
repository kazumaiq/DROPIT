import { nowSec } from '../config';
import type { Repository } from '../db/repository';
import type { TelegramApi } from '../telegram/api';
import type { BotSettings, RequiredChannel, TgUser, UserRecord } from '../types';
import { formatSubGateMessage } from '../ui/formatters';
import { buildSubGateKeyboard } from '../ui/keyboards';

export interface SubscriptionCheckResult {
  allowed: boolean;
  missingChannels: RequiredChannel[];
  checkedLive: boolean;
  convertedNow: boolean;
}

export interface ChannelDiagnostic {
  channel: RequiredChannel;
  botCanCheck: boolean;
  chatTitle?: string;
  botStatus?: string;
  error?: string;
}

function isMemberStatus(status: string, isMember?: boolean): boolean {
  if (status === 'creator' || status === 'administrator' || status === 'member') {
    return true;
  }
  if (status === 'restricted' && isMember === true) {
    return true;
  }
  return false;
}

/**
 * Checks whether a user satisfies all active mandatory subscription channels.
 * Admins and VIP users bypass automatically.
 */
export async function checkUserSubscription(
  api: TelegramApi,
  repo: Repository,
  user: UserRecord,
  settings: BotSettings,
  options: {
    bypassCache?: boolean;
    isAnonymousGroupAdmin?: boolean;
    senderChat?: { id: number; username?: string };
  } = {}
): Promise<SubscriptionCheckResult> {
  if (
    !settings.forceSubEnabled ||
    user.is_admin === 1 ||
    user.is_vip === 1 ||
    options.isAnonymousGroupAdmin
  ) {
    return { allowed: true, missingChannels: [], checkedLive: false, convertedNow: false };
  }

  const channels = await repo.listRequiredChannels(true);
  if (channels.length === 0) {
    return { allowed: true, missingChannels: [], checkedLive: false, convertedNow: false };
  }

  // If posting via Send-As-Channel (Telegram hides personal user_id, so getChatMember cannot be called on a channel ID)
  if (user.id <= 0 || options.senderChat) {
    const sc = options.senderChat;
    if (sc) {
      const matchesRequired = channels.some((ch) => {
        const cid = ch.chat_id.toLowerCase();
        return (
          cid === String(sc.id) ||
          (sc.username && cid === `@${sc.username.toLowerCase()}`)
        );
      });
      if (matchesRequired) {
        return { allowed: true, missingChannels: [], checkedLive: false, convertedNow: false };
      }
    }
    return { allowed: false, missingChannels: channels, checkedLive: false, convertedNow: false };
  }

  // Fast cache path if recently verified
  if (
    !options.bypassCache &&
    user.is_subscribed === 1 &&
    settings.subCacheTtlSec > 0 &&
    nowSec() - user.sub_checked_at < settings.subCacheTtlSec
  ) {
    return { allowed: true, missingChannels: [], checkedLive: false, convertedNow: false };
  }

  const missing: RequiredChannel[] = [];
  const checks = await Promise.all(
    channels.map(async (ch) => {
      try {
        const member = await api.getChatMember(ch.chat_id, user.id);
        return { ch, ok: isMemberStatus(member.status, member.is_member), error: null };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await repo.logError('sub_check', `Channel ${ch.chat_id} check failed for user ${user.id}`, msg);
        return { ch, ok: !settings.forceSubStrict, error: msg };
      }
    })
  );

  for (const res of checks) {
    if (!res.ok) {
      missing.push(res.ch);
    }
  }

  const allowed = missing.length === 0;
  const convertedNow = allowed && user.is_subscribed === 0;
  await repo.updateUserSubscription(user.id, allowed, convertedNow);

  return {
    allowed,
    missingChannels: missing,
    checkedLive: true,
    convertedNow,
  };
}

/**
 * Persists the user's pending request and renders the inline subscription gate card.
 */
export async function sendSubscriptionGate(params: {
  api: TelegramApi;
  repo: Repository;
  chatId: number;
  replyToMsgId?: number;
  messageThreadId?: number;
  user: TgUser;
  missingChannels: RequiredChannel[];
  actionType: 'track' | 'search' | 'pick';
  payload: string;
  displayQuery?: string;
  settings: BotSettings;
}): Promise<void> {
  const pendingId = await params.repo.createPendingAction(
    params.user.id,
    params.chatId,
    params.replyToMsgId ?? null,
    params.actionType,
    params.payload
  );

  const text = formatSubGateMessage(
    params.user,
    params.missingChannels,
    params.settings,
    params.displayQuery
  );
  const replyMarkup = buildSubGateKeyboard(params.missingChannels, pendingId, params.settings);

  await params.api.sendMessage({
    chat_id: params.chatId,
    text,
    reply_markup: replyMarkup,
    ...(params.replyToMsgId
      ? {
          reply_parameters: {
            message_id: params.replyToMsgId,
            allow_sending_without_reply: true,
          },
        }
      : {}),
    ...(params.messageThreadId ? { message_thread_id: params.messageThreadId } : {}),
  });
}

/**
 * Verifies whether the bot itself has admin/member permissions to check subscribers in each channel.
 */
export async function diagnoseChannelAccess(
  api: TelegramApi,
  channels: RequiredChannel[]
): Promise<ChannelDiagnostic[]> {
  let botId: number | null = null;
  try {
    const me = await api.getMe();
    botId = me.id;
  } catch {
    botId = null;
  }

  return Promise.all(
    channels.map(async (channel): Promise<ChannelDiagnostic> => {
      try {
        const chat = await api.getChat(channel.chat_id);
        let botStatus: string | undefined;
        let canCheck = false;
        if (botId) {
          const member = await api.getChatMember(channel.chat_id, botId);
          botStatus = member.status;
          canCheck = member.status === 'administrator' || member.status === 'creator';
        }
        return {
          channel,
          botCanCheck: canCheck,
          chatTitle: chat.title || channel.title,
          botStatus,
        };
      } catch (err) {
        return {
          channel,
          botCanCheck: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })
  );
}
