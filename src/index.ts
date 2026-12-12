import { syncBotCommands } from './bot/admin/panel';
import { purgeDueEphemeralMessages } from './bot/cleanup';
import { processUpdate } from './bot/router';
import { diagnoseChannelAccess } from './bot/subscription';
import { getBotName } from './config';
import { Repository } from './db/repository';
import { ensureSchema } from './db/schema';
import { TelegramApi } from './telegram/api';
import type { Env, TgUpdate } from './types';
import { renderLandingHtml, renderSetupHtml } from './web/pages';

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Telegram Webhook Endpoint
    if (path === '/webhook' && request.method === 'POST') {
      if (!env.BOT_TOKEN) {
        return jsonResponse({ ok: false, error: 'BOT_TOKEN is not configured' }, 500);
      }

      if (env.WEBHOOK_SECRET) {
        const provided = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
        if (provided !== env.WEBHOOK_SECRET) {
          return jsonResponse({ ok: false, error: 'Invalid webhook secret' }, 401);
        }
      }

      let update: TgUpdate;
      try {
        update = (await request.json()) as TgUpdate;
      } catch {
        return jsonResponse({ ok: false, error: 'Malformed JSON body' }, 400);
      }

      // Immediately return 200 OK to Telegram while processing audio download/upload in background
      ctx.waitUntil(processUpdate(env, update, ctx));
      return jsonResponse({ ok: true });
    }

    // 2. One-Click Webhook & Commands Setup Endpoint
    if (path === '/setup' && request.method === 'GET') {
      if (!env.BOT_TOKEN) {
        return htmlResponse(
          renderSetupHtml({
            botName: getBotName(env),
            webhookUrl: `${url.origin}/webhook`,
            webhookOk: false,
            commandsOk: false,
            channels: [],
            error: 'Секрет BOT_TOKEN не задан в настройках Cloudflare Workers!',
          }),
          500
        );
      }

      if (env.WEBHOOK_SECRET) {
        const provided = url.searchParams.get('secret');
        if (provided !== env.WEBHOOK_SECRET) {
          return jsonResponse({ ok: false, error: 'Pass ?secret=<WEBHOOK_SECRET>' }, 401);
        }
      }

      const webhookUrl = `${url.origin}/webhook`;
      const api = new TelegramApi(env.BOT_TOKEN);

      try {
        await ensureSchema(env);
        const repo = new Repository(env.DB, env);
        const me = await api.getMe();
        const webhookOk = await api.setWebhook(webhookUrl, env.WEBHOOK_SECRET);
        let commandsOk = true;
        try {
          await syncBotCommands(api);
        } catch {
          commandsOk = false;
        }
        const requiredChannels = await repo.listRequiredChannels(true);
        const channels = await diagnoseChannelAccess(api, requiredChannels);

        return htmlResponse(
          renderSetupHtml({
            botName: getBotName(env),
            botUsername: me.username,
            webhookUrl,
            webhookOk,
            commandsOk,
            channels,
          })
        );
      } catch (err) {
        return htmlResponse(
          renderSetupHtml({
            botName: getBotName(env),
            webhookUrl,
            webhookOk: false,
            commandsOk: false,
            channels: [],
            error: err instanceof Error ? err.message : String(err),
          }),
          500
        );
      }
    }

    // 3. Healthcheck JSON Endpoint
    if (path === '/health') {
      return jsonResponse({
        ok: true,
        bot: getBotName(env),
        configured: Boolean(env.BOT_TOKEN && env.DB),
        timestamp: new Date().toISOString(),
      });
    }

    // 4. Status Landing Page
    return htmlResponse(
      renderLandingHtml({
        botName: getBotName(env),
        hasToken: Boolean(env.BOT_TOKEN),
        hasDb: Boolean(env.DB),
        hasSecret: Boolean(env.WEBHOOK_SECRET),
      })
    );
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!env.BOT_TOKEN || !env.DB) return;
    ctx.waitUntil(
      (async () => {
        await ensureSchema(env);
        const api = new TelegramApi(env.BOT_TOKEN);
        const repo = new Repository(env.DB, env);
        await purgeDueEphemeralMessages(api, repo, undefined, 40);
      })()
    );
  },
};
