import type { Repository } from '../db/repository';
import type { TelegramApi } from '../telegram/api';

export const EPHEMERAL_PICKER_TTL_SEC = 60;

/**
 * Schedules a temporary bot message (search picker, error, or group menu) for automatic
 * deletion after `ttlSec` seconds (default 60s).
 * When `replacePrevious` is true, immediately deletes any older message of the same kind
 * in the same chat so group chats never accumulate stale button pickers.
 */
export async function scheduleEphemeralMessage(
  api: TelegramApi,
  repo: Repository,
  chatId: number,
  messageId: number,
  options: { ttlSec?: number; kind?: string; replacePrevious?: boolean } = {}
): Promise<void> {
  const ttlSec = options.ttlSec ?? EPHEMERAL_PICKER_TTL_SEC;
  const kind = options.kind ?? 'picker';

  try {
    if (options.replacePrevious) {
      const previous = await repo.popPreviousEphemeralByKind(chatId, kind, messageId);
      if (previous.length > 0) {
        await Promise.allSettled(
          previous.map((row) => api.deleteMessage(row.chat_id, row.message_id))
        );
      }
    }
    await repo.scheduleMessageDelete(chatId, messageId, ttlSec, kind);
  } catch {
    // Cleanup scheduling is best-effort and must never break music delivery
  }
}

/**
 * Deletes all due ephemeral messages (called every minute by Cloudflare Cron Trigger
 * and opportunistically during webhook traffic).
 */
export async function purgeDueEphemeralMessages(
  api: TelegramApi,
  repo: Repository,
  chatId?: number,
  limit = 30
): Promise<number> {
  try {
    const due = await repo.popDueEphemeralMessages(limit, chatId);
    if (due.length === 0) return 0;
    await Promise.allSettled(due.map((row) => api.deleteMessage(row.chat_id, row.message_id)));
    return due.length;
  } catch {
    return 0;
  }
}
