import type { ChannelDiagnostic } from '../bot/subscription';
import { escapeHtml } from '../telegram/helpers';

export interface SetupPageData {
  botName: string;
  botUsername?: string;
  webhookUrl: string;
  webhookOk: boolean;
  commandsOk: boolean;
  channels: ChannelDiagnostic[];
  error?: string;
}

export function renderLandingHtml(opts: {
  botName: string;
  hasToken: boolean;
  hasDb: boolean;
  hasSecret: boolean;
}): string {
  const statusColor = opts.hasToken && opts.hasDb ? '#22c55e' : '#f59e0b';
  const statusText = opts.hasToken && opts.hasDb ? 'Online · Ready' : 'Configuration Required';

  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.botName)} — Telegram Music Bot</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, #181826, #09090f 65%); color: #f4f4f8;
    }
    .card {
      width: 100%; max-width: 560px; padding: 28px; border-radius: 20px;
      background: rgba(20, 20, 32, 0.88); border: 1px solid rgba(255,255,255,0.09);
      box-shadow: 0 24px 60px rgba(0,0,0,0.5);
    }
    .badge {
      display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px;
      border-radius: 999px; font-size: 13px; font-weight: 600;
      background: rgba(255,255,255,0.06); margin-bottom: 14px;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: ${statusColor}; }
    h1 { margin: 0 0 8px; font-size: 28px; letter-spacing: -0.02em; }
    p { margin: 0 0 18px; color: #a7a9be; line-height: 1.55; }
    .list { display: grid; gap: 10px; margin: 18px 0; }
    .row {
      display: flex; justify-content: space-between; align-items: center;
      padding: 12px 14px; border-radius: 12px; background: rgba(255,255,255,0.04);
      font-size: 14px;
    }
    .ok { color: #4ade80; font-weight: 600; }
    .warn { color: #fbbf24; font-weight: 600; }
    .btn {
      display: inline-block; width: 100%; text-align: center; text-decoration: none;
      padding: 13px 18px; border-radius: 12px; font-weight: 600; color: #fff;
      background: linear-gradient(135deg, #6366f1, #8b5cf6); margin-top: 8px;
    }
    code { background: rgba(255,255,255,0.08); padding: 2px 6px; border-radius: 6px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge"><span class="dot"></span>${statusText}</div>
    <h1>${escapeHtml(opts.botName)} Music Bot</h1>
    <p>Серверный Telegram-бот без рекламы на Cloudflare Workers + D1. Поддержка групп (<code>track название</code>), ЛС, инлайн-режима, премиум-эмодзи и админ-панели.</p>
    <div class="list">
      <div class="row"><span>BOT_TOKEN Secret</span><span class="${opts.hasToken ? 'ok' : 'warn'}">${opts.hasToken ? 'Настроен' : 'Не задан'}</span></div>
      <div class="row"><span>Cloudflare D1 (DB)</span><span class="${opts.hasDb ? 'ok' : 'warn'}">${opts.hasDb ? 'Подключена' : 'Не подключена'}</span></div>
      <div class="row"><span>Webhook Secret</span><span class="${opts.hasSecret ? 'ok' : 'warn'}">${opts.hasSecret ? 'Защищён' : 'Опционально'}</span></div>
    </div>
    ${
      opts.hasToken && !opts.hasSecret
        ? `<a class="btn" href="/setup">Активировать Webhook и команды (/setup)</a>`
        : opts.hasToken
          ? `<p style="font-size:13px;margin-top:12px;">Для активации открой <code>/setup?secret=ВАШ_WEBHOOK_SECRET</code></p>`
          : `<p style="font-size:13px;margin-top:12px;">Добавь переменную-секрет <code>BOT_TOKEN</code> в Cloudflare Workers → Settings → Variables and Secrets.</p>`
    }
  </div>
</body>
</html>`;
}

export function renderSetupHtml(data: SetupPageData): string {
  const chHtml = data.channels
    .map((c) => {
      const ok = c.botCanCheck;
      return `<div class="row">
        <span>Канал ${escapeHtml(c.channel.chat_id)}</span>
        <span class="${ok ? 'ok' : 'warn'}">${ok ? 'Бот админ ✓' : escapeHtml(c.error || 'Добавь бота в админы канала!')}</span>
      </div>`;
    })
    .join('');

  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Setup — ${escapeHtml(data.botName)}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top, #181826, #09090f 65%); color: #f4f4f8;
    }
    .card {
      width: 100%; max-width: 600px; padding: 28px; border-radius: 20px;
      background: rgba(20, 20, 32, 0.9); border: 1px solid rgba(255,255,255,0.09);
      box-shadow: 0 24px 60px rgba(0,0,0,0.5);
    }
    h1 { margin: 0 0 10px; font-size: 24px; }
    p, li { color: #b4b6cc; line-height: 1.55; font-size: 14px; }
    .list { display: grid; gap: 10px; margin: 18px 0; }
    .row {
      display: flex; justify-content: space-between; align-items: center; gap: 12px;
      padding: 12px 14px; border-radius: 12px; background: rgba(255,255,255,0.04); font-size: 14px;
    }
    .ok { color: #4ade80; font-weight: 600; }
    .warn { color: #fbbf24; font-weight: 600; }
    .err { color: #f87171; font-weight: 600; }
    .box {
      padding: 14px 16px; border-radius: 12px; background: rgba(99, 102, 241, 0.12);
      border: 1px solid rgba(99, 102, 241, 0.3); margin-top: 16px;
    }
    code { background: rgba(255,255,255,0.1); padding: 2px 6px; border-radius: 6px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Настройка ${escapeHtml(data.botName)} ${data.botUsername ? `(@${escapeHtml(data.botUsername)})` : ''}</h1>
    ${data.error ? `<p class="err">Ошибка: ${escapeHtml(data.error)}</p>` : ''}
    <div class="list">
      <div class="row"><span>База данных D1</span><span class="ok">Инициализирована ✓</span></div>
      <div class="row"><span>Webhook URL</span><span class="${data.webhookOk ? 'ok' : 'err'}">${data.webhookOk ? 'Установлен ✓' : 'Ошибка'}</span></div>
      <div class="row"><span>Команды Telegram</span><span class="${data.commandsOk ? 'ok' : 'warn'}">${data.commandsOk ? 'Синхронизированы ✓' : 'Частично'}</span></div>
      ${chHtml}
    </div>
    <p style="font-size:12px;opacity:.75;">Webhook: <code>${escapeHtml(data.webhookUrl)}</code></p>
    <div class="box">
      <strong style="display:block;margin-bottom:8px;">Чек-лист в @BotFather (обязательно для чатов):</strong>
      <ol style="margin:0;padding-left:18px;">
        <li><code>/setprivacy</code> → выбери бота → <b>Disable</b> (чтобы в группах работало <code>track название</code> без слеша!).</li>
        <li><code>/setinline</code> → выбери бота → включи Inline-поиск.</li>
        <li>Добавь бота в администраторы канала <code>@kazumaiqq</code> (для проверки подписки).</li>
        <li>Напиши боту в ЛС <code>/admin</code> — откроется полная админ-панель!</li>
      </ol>
    </div>
  </div>
</body>
</html>`;
}
