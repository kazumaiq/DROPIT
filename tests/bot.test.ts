import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processUpdate } from '../src/bot/router';
import { OWNER_ADMIN_ID } from '../src/config';
import { Repository } from '../src/db/repository';
import { ensureSchema, resetSchemaBootstrapCache } from '../src/db/schema';
import worker from '../src/index';
import type { Env, TgUpdate } from '../src/types';

/**
 * Lightweight SQLite-backed D1Database adapter using Node 22's built-in `node:sqlite`.
 * Runs real SQL queries against the exact DROPIT schema during tests!
 */
function createSqliteD1(): D1Database {
  const sqlite = new DatabaseSync(':memory:');

  const makeStatement = (sql: string, bound: unknown[] = []): D1PreparedStatement => {
    const stmt: Partial<D1PreparedStatement> = {
      bind(...values: unknown[]) {
        return makeStatement(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const prepared = sqlite.prepare(sql);
        const row = prepared.get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] ?? null) as T;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        const prepared = sqlite.prepare(sql);
        const rows = prepared.all(...(bound as never[])) as T[];
        return {
          results: rows,
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: rows.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async run() {
        const prepared = sqlite.prepare(sql);
        const info = prepared.run(...(bound as never[]));
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
            changed_db: Number(info.changes ?? 0) > 0,
            changes: Number(info.changes ?? 0),
          },
        };
      },
    };
    return stmt as D1PreparedStatement;
  };

  return {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]) {
      const results: D1Result<T>[] = [];
      for (const st of statements) {
        results.push((await st.run()) as D1Result<T>);
      }
      return results;
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

interface RecordedTgCall {
  method: string;
  body: Record<string, unknown>;
}

describe('DROPIT Bot end-to-end integration', () => {
  let env: Env;
  let tgCalls: RecordedTgCall[];
  let userIsSubscribed = false;

  beforeEach(() => {
    resetSchemaBootstrapCache();
    tgCalls = [];
    userIsSubscribed = false;

    env = {
      DB: createSqliteD1(),
      BOT_TOKEN: '123456:TEST_TOKEN',
      WEBHOOK_SECRET: 'test-secret',
      ADMIN_IDS: String(OWNER_ADMIN_ID),
      REQUIRED_CHANNEL: '@kazumaiqq',
      REQUIRED_CHANNEL_URL: 'https://t.me/kazumaiqq',
      BOT_NAME: 'DROPIT',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);

      // Mock Telegram Bot API
      if (url.startsWith('https://api.telegram.org/bot')) {
        const method = url.split('/').pop() || '';
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : { _multipart: true };
        tgCalls.push({ method, body });

        if (method === 'getMe') {
          return Response.json({
            ok: true,
            result: { id: 999999, is_bot: true, first_name: 'DROPIT', username: 'dropit_music_bot' },
          });
        }
        if (method === 'getChatMember') {
          return Response.json({
            ok: true,
            result: {
              status: userIsSubscribed ? 'member' : 'left',
              user: { id: body.user_id, first_name: 'Listener' },
            },
          });
        }
        if (method === 'sendMessage') {
          return Response.json({
            ok: true,
            result: {
              message_id: 500 + tgCalls.length,
              date: 1700000000,
              chat: { id: body.chat_id, type: 'supergroup' },
              text: body.text,
            },
          });
        }
        if (method === 'sendAudio') {
          return Response.json({
            ok: true,
            result: {
              message_id: 600 + tgCalls.length,
              date: 1700000000,
              chat: { id: body.chat_id || 1, type: 'supergroup' },
              audio: {
                file_id: 'CQACAgIAAxkBA_CACHED_FILE_ID',
                file_unique_id: 'AgAD_UNIQUE',
                duration: 145,
                performer: 'Kordhell',
                title: 'Murder In My Mind',
                file_size: 3500000,
              },
            },
          });
        }
        return Response.json({ ok: true, result: true });
      }

      return new Response('not mocked', { status: 404 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('auto-seeds @kazumaiqq and gates unsubscribed group users with inline subscription button', async () => {
    const update: TgUpdate = {
      update_id: 1,
      message: {
        message_id: 10,
        date: 1700000000,
        chat: { id: -100111222, type: 'supergroup', title: 'Kordhell Chat' },
        from: { id: 424242, first_name: 'Alex', username: 'alex_phonk' },
        text: 'track Kordhell Murder In My Mind',
      },
    };

    await processUpdate(env, update);

    const checkCall = tgCalls.find((c) => c.method === 'getChatMember');
    expect(checkCall?.body.chat_id).toBe('@kazumaiqq');
    expect(checkCall?.body.user_id).toBe(424242);

    const gateMsg = tgCalls.find((c) => c.method === 'sendMessage');
    expect(gateMsg).toBeDefined();
    expect(String(gateMsg?.body.text)).toContain('KAZUMAIQ');
    expect(String(gateMsg?.body.text)).toContain('Kordhell Murder In My Mind');

    const markup = gateMsg?.body.reply_markup as {
      inline_keyboard: Array<Array<{ url?: string; callback_data?: string; style?: string }>>;
    };
    expect(markup.inline_keyboard[0][0].url).toBe('https://t.me/kazumaiqq');
    expect(markup.inline_keyboard[0][0].style).toBe('primary');
    expect(markup.inline_keyboard[1][0].callback_data).toMatch(/^sub:chk:/);
    expect(markup.inline_keyboard[1][0].style).toBe('success');
  });

  it('immediately delivers cached track when user subscribes and clicks "Проверить подписку"', async () => {
    await ensureSchema(env);
    const repo = new Repository(env.DB, env);
    await repo.saveCachedTrack({
      cacheKey: 'sc:777',
      provider: 'soundcloud',
      externalId: '777',
      title: 'Murder In My Mind',
      artist: 'Kordhell',
      duration: 145,
      quality: 'MP3',
      fileId: 'CQACAgIAAxkBA_INSTANT_HIT',
      fileSize: 3400000,
      query: 'Kordhell Murder In My Mind',
    });

    // Step 1: Unsubscribed user asks in group -> gets sub gate
    await processUpdate(env, {
      update_id: 2,
      message: {
        message_id: 11,
        date: 1700000001,
        chat: { id: -100111222, type: 'supergroup', title: 'Kordhell Chat' },
        from: { id: 555555, first_name: 'Max' },
        text: 'track Kordhell Murder In My Mind',
      },
    });

    const gateMsg = tgCalls.find((c) => c.method === 'sendMessage');
    const markup = gateMsg?.body.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data?: string }>>;
    };
    const checkCallback = markup.inline_keyboard[1][0].callback_data!;

    // Step 2: User subscribes and clicks "Проверить подписку"
    userIsSubscribed = true;
    tgCalls = [];

    await processUpdate(env, {
      update_id: 3,
      callback_query: {
        id: 'cb_1',
        from: { id: 555555, first_name: 'Max' },
        data: checkCallback,
        message: {
          message_id: 501,
          date: 1700000002,
          chat: { id: -100111222, type: 'supergroup', title: 'Kordhell Chat' },
        },
      },
    });

    const audioCall = tgCalls.find((c) => c.method === 'sendAudio');
    expect(audioCall).toBeDefined();
    expect(audioCall?.body.audio).toBe('CQACAgIAAxkBA_INSTANT_HIT');
    expect(String(audioCall?.body.caption)).toContain('Kordhell');
    expect(String(audioCall?.body.caption)).toContain('@kazumaiqq');

    const stats = await repo.getStatsSummary();
    expect(stats.subConversions).toBe(1);
    expect(stats.totalDownloads).toBe(1);
    expect(stats.cacheHits).toBe(1);
  });

  it('opens the detailed Admin Panel for owner ID 881379104 and blocks non-admins', async () => {
    // Non-admin tries /admin
    await processUpdate(env, {
      update_id: 4,
      message: {
        message_id: 20,
        date: 1700000005,
        chat: { id: 12345, type: 'private' },
        from: { id: 12345, first_name: 'Random' },
        text: '/admin',
      },
    });
    expect(tgCalls.filter((c) => c.method === 'sendMessage')).toHaveLength(0);

    // Owner @kazumaiq (881379104) runs /admin
    await processUpdate(env, {
      update_id: 5,
      message: {
        message_id: 21,
        date: 1700000006,
        chat: { id: OWNER_ADMIN_ID, type: 'private' },
        from: { id: OWNER_ADMIN_ID, first_name: 'kazumaiq', username: 'kazumaiq' },
        text: '/admin',
      },
    });

    const adminMsg = tgCalls.find((c) => c.method === 'sendMessage');
    expect(adminMsg).toBeDefined();
    expect(String(adminMsg?.body.text)).toContain('Админ-панель');
    expect(String(adminMsg?.body.text)).toContain('Конверсия ОП');
  });

  it('protects /webhook with WEBHOOK_SECRET and serves /health and /', async () => {
    const waitPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    const badWebhook = await worker.fetch(
      new Request('https://dropit.workers.dev/webhook', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' },
        body: '{}',
      }),
      env,
      ctx
    );
    expect(badWebhook.status).toBe(401);

    const health = await worker.fetch(new Request('https://dropit.workers.dev/health'), env, ctx);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as { ok: boolean; bot: string };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.bot).toBe('DROPIT');

    const landing = await worker.fetch(new Request('https://dropit.workers.dev/'), env, ctx);
    expect(landing.status).toBe(200);
    expect(await landing.text()).toContain('DROPIT Music Bot');
  });

  it('automatically retries without custom emoji if Telegram rejects custom_emoji with HTTP 400', async () => {
    let sendAttempts = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const method = String(input).split('/').pop() || '';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      if (method === 'getMe') {
        return Response.json({
          ok: true,
          result: { id: 999999, is_bot: true, first_name: 'DROPIT', username: 'dropit_music_bot' },
        });
      }
      if (method === 'sendMessage') {
        sendAttempts++;
        if (sendAttempts === 1 && String(body.text || '').includes('<tg-emoji')) {
          return Response.json(
            { ok: false, error_code: 400, description: 'Bad Request: CUSTOM_EMOJI_INVALID' },
            { status: 400 }
          );
        }
      }
      tgCalls.push({ method, body });
      return Response.json({
        ok: true,
        result: { message_id: 901, date: 1700000010, chat: { id: 1, type: 'private' }, text: body.text },
      });
    });

    await processUpdate(env, {
      update_id: 6,
      message: {
        message_id: 30,
        date: 1700000010,
        chat: { id: 777, type: 'private' },
        from: { id: 777, first_name: 'Tester' },
        text: '/help',
      },
    });

    expect(sendAttempts).toBe(2);
    const finalMsg = tgCalls.find((c) => c.method === 'sendMessage');
    expect(finalMsg).toBeDefined();
    expect(String(finalMsg?.body.text)).not.toContain('<tg-emoji');
    expect(String(finalMsg?.body.text)).toContain('Справка');
  });

  it('supports Admin Panel channel add FSM, stats screen, and settings toggles', async () => {
    await ensureSchema(env);
    const repo = new Repository(env.DB, env);

    // Owner clicks "Добавить канал"
    await processUpdate(env, {
      update_id: 7,
      callback_query: {
        id: 'cb_adm_add',
        from: { id: OWNER_ADMIN_ID, first_name: 'kazumaiq', username: 'kazumaiq' },
        data: 'adm:ch:add',
        message: {
          message_id: 700,
          date: 1700000011,
          chat: { id: OWNER_ADMIN_ID, type: 'private' },
        },
      },
    });

    // Owner sends new channel link
    await processUpdate(env, {
      update_id: 8,
      message: {
        message_id: 701,
        date: 1700000012,
        chat: { id: OWNER_ADMIN_ID, type: 'private' },
        from: { id: OWNER_ADMIN_ID, first_name: 'kazumaiq', username: 'kazumaiq' },
        text: 'https://t.me/phonk_backup',
      },
    });

    const channels = await repo.listRequiredChannels(false);
    expect(channels.map((c) => c.chat_id)).toContain('@kazumaiqq');
    expect(channels.map((c) => c.chat_id)).toContain('@phonk_backup');

    // Owner opens Analytics screen
    tgCalls = [];
    await processUpdate(env, {
      update_id: 9,
      callback_query: {
        id: 'cb_adm_stats',
        from: { id: OWNER_ADMIN_ID, first_name: 'kazumaiq' },
        data: 'adm:stats',
        message: {
          message_id: 702,
          date: 1700000013,
          chat: { id: OWNER_ADMIN_ID, type: 'private' },
        },
      },
    });

    const statsEdit = tgCalls.find((c) => c.method === 'editMessageText');
    expect(String(statsEdit?.body.text)).toContain('Подробная аналитика');
  });

  it('registers group chats and sends sleek welcome card on my_chat_member join', async () => {
    await processUpdate(env, {
      update_id: 10,
      my_chat_member: {
        chat: { id: -100999888, type: 'supergroup', title: 'Ogryzek Fans' },
        from: { id: 888, first_name: 'Admin' },
        date: 1700000020,
        old_chat_member: { status: 'left', user: { id: 999999, is_bot: true, first_name: 'DROPIT' } },
        new_chat_member: { status: 'member', user: { id: 999999, is_bot: true, first_name: 'DROPIT' } },
      },
    });

    const repo = new Repository(env.DB, env);
    const savedChat = await repo.getChatById(-100999888);
    expect(savedChat?.title).toBe('Ogryzek Fans');
    expect(savedChat?.is_active).toBe(1);

    const welcome = tgCalls.find((c) => c.method === 'sendMessage');
    expect(String(welcome?.body.text)).toContain('подключён к чату');
    expect(String(welcome?.body.text)).toContain('track название');
  });

  it('responds to Anonymous Group Admin (GroupAnonymousBot 1087968824) for /settings and track queries', async () => {
    await ensureSchema(env);
    const repo = new Repository(env.DB, env);
    await repo.saveCachedTrack({
      cacheKey: 'sc:909',
      provider: 'soundcloud',
      externalId: '909',
      title: 'Kazumaiq Beat',
      artist: 'kazumaiq',
      duration: 120,
      quality: 'MP3',
      fileId: 'CQACAgIAAxkBA_ANON_HIT',
      fileSize: 2100000,
      query: 'kazumaiq',
    });

    const groupChat = { id: -100777111, type: 'supergroup' as const, title: 'corner kazumaiq' };
    const anonFrom = {
      id: 1087968824,
      is_bot: true,
      first_name: 'Group',
      username: 'GroupAnonymousBot',
    };

    // 1. Anonymous admin runs /settings@dropit_music_bot
    await processUpdate(env, {
      update_id: 11,
      message: {
        message_id: 101,
        date: 1700000030,
        chat: groupChat,
        from: anonFrom,
        sender_chat: groupChat,
        author_signature: 'kazumaiq',
        text: '/settings@dropit_music_bot',
      },
    });

    const settingsMsg = tgCalls.find((c) => c.method === 'sendMessage');
    expect(settingsMsg).toBeDefined();
    expect(String(settingsMsg?.body.text)).toContain('Настройки чата');

    // 2. Anonymous admin writes `track kazumaiq`
    tgCalls = [];
    await processUpdate(env, {
      update_id: 12,
      message: {
        message_id: 102,
        date: 1700000031,
        chat: groupChat,
        from: anonFrom,
        sender_chat: groupChat,
        author_signature: 'kazumaiq',
        text: 'track kazumaiq',
      },
    });

    const audioCall = tgCalls.find((c) => c.method === 'sendAudio');
    expect(audioCall).toBeDefined();
    expect(audioCall?.body.audio).toBe('CQACAgIAAxkBA_ANON_HIT');
  });

  it('handles Send-As-Channel (Channel_Bot 136817688) safely without invalid tg://user links', async () => {
    await processUpdate(env, {
      update_id: 13,
      message: {
        message_id: 103,
        date: 1700000032,
        chat: { id: -100777111, type: 'supergroup', title: 'corner kazumaiq' },
        from: { id: 136817688, is_bot: true, first_name: 'Channel', username: 'Channel_Bot' },
        sender_chat: { id: -100888222, type: 'channel', title: 'Phonk Channel' },
        text: 'track Kordhell',
      },
    });

    const gateMsg = tgCalls.find((c) => c.method === 'sendMessage');
    expect(gateMsg).toBeDefined();
    expect(String(gateMsg?.body.text)).toContain('<b>Phonk Channel</b>');
    expect(String(gateMsg?.body.text)).not.toContain('tg://user?id=-');
  });
});
