import type {
  InlineKeyboardMarkup,
  TgBotCommand,
  TgChat,
  TgChatMember,
  TgInlineQueryResult,
  TgMessage,
  TgUser,
} from '../types';
import { stripCustomEmojiHtml, stripKeyboardPremium } from '../ui/emoji';

export interface TelegramApiError {
  ok: false;
  error_code: number;
  description: string;
  parameters?: {
    retry_after?: number;
    migrate_to_chat_id?: number;
  };
}

export class TgError extends Error {
  constructor(
    public readonly method: string,
    public readonly errorCode: number,
    public readonly description: string,
    public readonly retryAfter?: number
  ) {
    super(`Telegram ${method} failed (${errorCode}): ${description}`);
    this.name = 'TgError';
  }
}

function isCustomEmojiOrStyleError(desc: string): boolean {
  const lower = desc.toLowerCase();
  return (
    lower.includes('custom_emoji') ||
    lower.includes('custom emoji') ||
    lower.includes('document_invalid') ||
    lower.includes('button_icon') ||
    lower.includes('style') ||
    lower.includes('emoji_id')
  );
}

export interface SendMessageOptions {
  chat_id: number | string;
  text: string;
  parse_mode?: 'HTML';
  reply_markup?: InlineKeyboardMarkup;
  reply_parameters?: {
    message_id: number;
    allow_sending_without_reply?: boolean;
  };
  message_thread_id?: number;
  link_preview_options?: { is_disabled?: boolean };
  disable_notification?: boolean;
}

export interface EditMessageTextOptions {
  chat_id: number | string;
  message_id: number;
  text: string;
  parse_mode?: 'HTML';
  reply_markup?: InlineKeyboardMarkup;
  link_preview_options?: { is_disabled?: boolean };
}

export interface SendAudioFileOptions {
  chat_id: number | string;
  audio: string | { data: Uint8Array; filename: string; mimeType: string };
  thumbnail?: { data: Uint8Array; filename: string; mimeType: string };
  caption?: string;
  parse_mode?: 'HTML';
  duration?: number;
  performer?: string;
  title?: string;
  reply_markup?: InlineKeyboardMarkup;
  reply_parameters?: {
    message_id: number;
    allow_sending_without_reply?: boolean;
  };
  message_thread_id?: number;
}

export class TelegramApi {
  private readonly baseUrl: string;
  private cachedMe: TgUser | null = null;

  constructor(token: string) {
    this.baseUrl = `https://api.telegram.org/bot${token}`;
  }

  private async request<T>(method: string, payload: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${this.baseUrl}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = (await res.json()) as { ok: true; result: T } | TelegramApiError;
    if (!data.ok) {
      throw new TgError(
        method,
        data.error_code ?? res.status,
        data.description || res.statusText,
        data.parameters?.retry_after
      );
    }
    return data.result;
  }

  private async requestWithPremiumFallback<T>(
    method: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    try {
      return await this.request<T>(method, payload);
    } catch (err) {
      if (err instanceof TgError && err.errorCode === 400 && isCustomEmojiOrStyleError(err.description)) {
        const fallbackPayload: Record<string, unknown> = { ...payload };
        if (typeof fallbackPayload.text === 'string') {
          fallbackPayload.text = stripCustomEmojiHtml(fallbackPayload.text);
        }
        if (typeof fallbackPayload.caption === 'string') {
          fallbackPayload.caption = stripCustomEmojiHtml(fallbackPayload.caption);
        }
        const rm = fallbackPayload.reply_markup as InlineKeyboardMarkup | undefined;
        if (rm?.inline_keyboard) {
          fallbackPayload.reply_markup = {
            inline_keyboard: stripKeyboardPremium(rm.inline_keyboard),
          };
        }
        return this.request<T>(method, fallbackPayload);
      }
      throw err;
    }
  }

  async getMe(): Promise<TgUser> {
    if (this.cachedMe) return this.cachedMe;
    const me = await this.request<TgUser>('getMe', {});
    this.cachedMe = me;
    return me;
  }

  async sendMessage(opts: SendMessageOptions): Promise<TgMessage> {
    return this.requestWithPremiumFallback<TgMessage>('sendMessage', {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...opts,
    });
  }

  async editMessageText(opts: EditMessageTextOptions): Promise<TgMessage | true> {
    try {
      return await this.requestWithPremiumFallback<TgMessage | true>('editMessageText', {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...opts,
      });
    } catch (err) {
      if (
        err instanceof TgError &&
        err.description.toLowerCase().includes('message is not modified')
      ) {
        return true;
      }
      throw err;
    }
  }

  async editMessageReplyMarkup(
    chatId: number | string,
    messageId: number,
    replyMarkup?: InlineKeyboardMarkup
  ): Promise<TgMessage | true> {
    try {
      return await this.requestWithPremiumFallback<TgMessage | true>('editMessageReplyMarkup', {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: replyMarkup,
      });
    } catch (err) {
      if (
        err instanceof TgError &&
        err.description.toLowerCase().includes('message is not modified')
      ) {
        return true;
      }
      throw err;
    }
  }

  async deleteMessage(chatId: number | string, messageId: number): Promise<boolean> {
    try {
      return await this.request<boolean>('deleteMessage', {
        chat_id: chatId,
        message_id: messageId,
      });
    } catch {
      return false;
    }
  }

  async copyMessage(params: {
    chat_id: number | string;
    from_chat_id: number | string;
    message_id: number;
    reply_markup?: InlineKeyboardMarkup;
  }): Promise<{ message_id: number }> {
    return this.requestWithPremiumFallback<{ message_id: number }>('copyMessage', params);
  }

  async sendChatAction(
    chatId: number | string,
    action: 'typing' | 'upload_voice' | 'upload_document',
    messageThreadId?: number
  ): Promise<void> {
    try {
      await this.request<boolean>('sendChatAction', {
        chat_id: chatId,
        action,
        ...(messageThreadId ? { message_thread_id: messageThreadId } : {}),
      });
    } catch {
      // Non-critical visual indicator
    }
  }

  async sendAudio(opts: SendAudioFileOptions): Promise<TgMessage> {
    // Fast path: sending by cached Telegram file_id or URL via JSON
    if (typeof opts.audio === 'string') {
      const payload: Record<string, unknown> = {
        chat_id: opts.chat_id,
        audio: opts.audio,
        parse_mode: opts.parse_mode ?? 'HTML',
      };
      if (opts.caption) payload.caption = opts.caption;
      if (opts.duration) payload.duration = opts.duration;
      if (opts.performer) payload.performer = opts.performer;
      if (opts.title) payload.title = opts.title;
      if (opts.reply_markup) payload.reply_markup = opts.reply_markup;
      if (opts.reply_parameters) payload.reply_parameters = opts.reply_parameters;
      if (opts.message_thread_id) payload.message_thread_id = opts.message_thread_id;
      return this.requestWithPremiumFallback<TgMessage>('sendAudio', payload);
    }

    // Multipart upload path with automatic premium emoji fallback retry
    const buildFormData = (stripPremium: boolean): FormData => {
      const form = new FormData();
      form.append('chat_id', String(opts.chat_id));
      form.append('parse_mode', opts.parse_mode ?? 'HTML');

      const audioObj = opts.audio as { data: Uint8Array; filename: string; mimeType: string };
      const audioBuf = audioObj.data.buffer.slice(
        audioObj.data.byteOffset,
        audioObj.data.byteOffset + audioObj.data.byteLength
      ) as ArrayBuffer;
      form.append('audio', new Blob([audioBuf], { type: audioObj.mimeType }), audioObj.filename);

      if (opts.thumbnail) {
        const thumbBuf = opts.thumbnail.data.buffer.slice(
          opts.thumbnail.data.byteOffset,
          opts.thumbnail.data.byteOffset + opts.thumbnail.data.byteLength
        ) as ArrayBuffer;
        form.append(
          'thumbnail',
          new Blob([thumbBuf], { type: opts.thumbnail.mimeType }),
          opts.thumbnail.filename
        );
      }

      if (opts.caption) {
        form.append('caption', stripPremium ? stripCustomEmojiHtml(opts.caption) : opts.caption);
      }
      if (opts.duration && opts.duration > 0) {
        form.append('duration', String(Math.floor(opts.duration)));
      }
      if (opts.performer) {
        form.append('performer', opts.performer.slice(0, 64));
      }
      if (opts.title) {
        form.append('title', opts.title.slice(0, 64));
      }
      if (opts.reply_markup) {
        const markup = stripPremium
          ? { inline_keyboard: stripKeyboardPremium(opts.reply_markup.inline_keyboard) }
          : opts.reply_markup;
        form.append('reply_markup', JSON.stringify(markup));
      }
      if (opts.reply_parameters) {
        form.append('reply_parameters', JSON.stringify(opts.reply_parameters));
      }
      if (opts.message_thread_id) {
        form.append('message_thread_id', String(opts.message_thread_id));
      }
      return form;
    };

    const upload = async (stripPremium: boolean): Promise<TgMessage> => {
      const res = await fetch(`${this.baseUrl}/sendAudio`, {
        method: 'POST',
        body: buildFormData(stripPremium),
      });
      const data = (await res.json()) as { ok: true; result: TgMessage } | TelegramApiError;
      if (!data.ok) {
        throw new TgError(
          'sendAudio',
          data.error_code ?? res.status,
          data.description || res.statusText,
          data.parameters?.retry_after
        );
      }
      return data.result;
    };

    try {
      return await upload(false);
    } catch (err) {
      if (err instanceof TgError && err.errorCode === 400 && isCustomEmojiOrStyleError(err.description)) {
        return upload(true);
      }
      throw err;
    }
  }

  async answerCallbackQuery(
    callbackQueryId: string,
    opts?: { text?: string; show_alert?: boolean }
  ): Promise<void> {
    try {
      await this.request<boolean>('answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...(opts?.text ? { text: opts.text.slice(0, 195) } : {}),
        ...(opts?.show_alert ? { show_alert: true } : {}),
      });
    } catch {
      // Ignore expired callback query answers
    }
  }

  async answerInlineQuery(
    inlineQueryId: string,
    results: TgInlineQueryResult[],
    opts?: {
      cache_time?: number;
      is_personal?: boolean;
      button?: { text: string; start_parameter: string };
    }
  ): Promise<void> {
    try {
      await this.request<boolean>('answerInlineQuery', {
        inline_query_id: inlineQueryId,
        results,
        cache_time: opts?.cache_time ?? 30,
        is_personal: opts?.is_personal ?? true,
        ...(opts?.button ? { button: opts.button } : {}),
      });
    } catch {
      // Ignore expired inline queries
    }
  }

  async getChatMember(chatId: number | string, userId: number): Promise<TgChatMember> {
    return this.request<TgChatMember>('getChatMember', {
      chat_id: chatId,
      user_id: userId,
    });
  }

  async getChat(chatId: number | string): Promise<TgChat> {
    return this.request<TgChat>('getChat', { chat_id: chatId });
  }

  async leaveChat(chatId: number | string): Promise<boolean> {
    return this.request<boolean>('leaveChat', { chat_id: chatId });
  }

  async setWebhook(url: string, secretToken?: string): Promise<boolean> {
    return this.request<boolean>('setWebhook', {
      url,
      allowed_updates: ['message', 'callback_query', 'inline_query', 'my_chat_member'],
      drop_pending_updates: false,
      ...(secretToken ? { secret_token: secretToken } : {}),
    });
  }

  async getWebhookInfo(): Promise<{
    url: string;
    pending_update_count: number;
    last_error_date?: number;
    last_error_message?: string;
  }> {
    return this.request('getWebhookInfo', {});
  }

  async setMyCommands(
    commands: TgBotCommand[],
    scope?:
      | { type: 'default' }
      | { type: 'all_private_chats' }
      | { type: 'all_group_chats' }
      | { type: 'chat'; chat_id: number }
  ): Promise<boolean> {
    return this.request<boolean>('setMyCommands', {
      commands,
      ...(scope ? { scope } : {}),
    });
  }
}
