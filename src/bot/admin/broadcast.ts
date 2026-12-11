import type { Repository } from '../../db/repository';
import { TgError, type TelegramApi } from '../../telegram/api';
import { formatNumber } from '../../telegram/helpers';
import type { BotSettings, InlineKeyboardMarkup } from '../../types';
import { em, makeBtn } from '../../ui/emoji';

export interface BroadcastPayload {
  target: 'users' | 'chats' | 'all';
  fromChatId: number;
  messageId: number;
  buttonText?: string;
  buttonUrl?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a rate-limited broadcast using `copyMessage` (supports text, photos, videos, albums, HTML)
 * and automatically deactivates unreachable users/chats.
 */
export async function runBroadcast(params: {
  api: TelegramApi;
  repo: Repository;
  settings: BotSettings;
  adminId: number;
  statusChatId: number;
  statusMessageId: number;
  payload: BroadcastPayload;
}): Promise<void> {
  const { api, repo, settings, adminId, statusChatId, statusMessageId, payload } = params;
  const p = settings.premiumEmojiEnabled;

  const userIds =
    payload.target === 'users' || payload.target === 'all'
      ? await repo.listActiveDmUserIds()
      : [];
  const chatIds =
    payload.target === 'chats' || payload.target === 'all'
      ? await repo.listActiveGroupChatIds()
      : [];

  const targets: Array<{ id: number; kind: 'user' | 'chat' }> = [
    ...userIds.map((id) => ({ id, kind: 'user' as const })),
    ...chatIds.map((id) => ({ id, kind: 'chat' as const })),
  ];

  const broadcastId = await repo.createBroadcast(adminId, payload.target, targets.length);

  if (targets.length === 0) {
    await repo.finishBroadcast(broadcastId, 0, 0, 'empty');
    await api.editMessageText({
      chat_id: statusChatId,
      message_id: statusMessageId,
      text: `${em('WARNING', p)} <b>Нет активных получателей</b> для выбранной аудитории.`,
      reply_markup: {
        inline_keyboard: [
          [
            makeBtn({
              text: 'Назад в админку',
              emoji: 'BACK',
              premiumEnabled: p,
              callback_data: 'adm:home',
            }),
          ],
        ],
      },
    });
    return;
  }

  const replyMarkup: InlineKeyboardMarkup | undefined =
    payload.buttonText && payload.buttonUrl
      ? {
          inline_keyboard: [
            [
              makeBtn({
                text: payload.buttonText,
                emoji: 'LINK_SPARKLE',
                premiumEnabled: p,
                style: 'primary',
                url: payload.buttonUrl,
              }),
            ],
          ],
        }
      : undefined;

  let sent = 0;
  let failed = 0;
  const BATCH = 15;

  for (let i = 0; i < targets.length; i += BATCH) {
    const slice = targets.slice(i, i + BATCH);
    await Promise.all(
      slice.map(async (target) => {
        try {
          await api.copyMessage({
            chat_id: target.id,
            from_chat_id: payload.fromChatId,
            message_id: payload.messageId,
            reply_markup: replyMarkup,
          });
          sent++;
        } catch (err) {
          failed++;
          if (err instanceof TgError) {
            // Handle rate limit once
            if (err.errorCode === 429 && err.retryAfter) {
              await sleep(Math.min(err.retryAfter, 5) * 1000);
              try {
                await api.copyMessage({
                  chat_id: target.id,
                  from_chat_id: payload.fromChatId,
                  message_id: payload.messageId,
                  reply_markup: replyMarkup,
                });
                sent++;
                failed--;
                return;
              } catch {
                // fall through
              }
            }
            // Deactivate blocked users or kicked group chats
            if (err.errorCode === 403 || err.errorCode === 400) {
              if (target.kind === 'user') {
                await repo.setUserFlag(target.id, 'is_active_dm', false);
              } else {
                await repo.setChatActive(target.id, false);
              }
            }
          }
        }
      })
    );

    if (i + BATCH < targets.length) {
      await sleep(350);
    }
  }

  await repo.finishBroadcast(broadcastId, sent, failed, 'completed');

  const rate = targets.length > 0 ? Math.round((sent / targets.length) * 100) : 0;
  await api.editMessageText({
    chat_id: statusChatId,
    message_id: statusMessageId,
    text: [
      `${em('CHECK', p)} <b>Рассылка #${broadcastId} завершена!</b>`,
      ``,
      `<blockquote>${em('USERS', p)} <b>Всего целей:</b> ${formatNumber(targets.length)}`,
      `${em('VERIFY', p)} <b>Доставлено:</b> <b>${formatNumber(sent)}</b> (${rate}%)`,
      `${em('CROSS', p)} <b>Ошибок / заблокировали:</b> ${formatNumber(failed)}</blockquote>`,
    ].join('\n'),
    reply_markup: {
      inline_keyboard: [
        [
          makeBtn({
            text: 'К рассылкам',
            emoji: 'MEGAPHONE',
            premiumEnabled: p,
            callback_data: 'adm:bcast',
          }),
          makeBtn({
            text: 'Главная',
            emoji: 'CROWN',
            premiumEnabled: p,
            callback_data: 'adm:home',
          }),
        ],
      ],
    },
  });
}
