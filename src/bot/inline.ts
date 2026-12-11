import type { Repository } from '../db/repository';
import { searchAllProviders } from '../music/engine';
import type { TelegramApi } from '../telegram/api';
import { escapeHtml, formatDuration } from '../telegram/helpers';
import type {
  BotSettings,
  TgInlineQuery,
  TgInlineQueryResult,
} from '../types';
import { em, makeBtn } from '../ui/emoji';
import { formatTrackCaption } from '../ui/formatters';
import { checkUserSubscription } from './subscription';
import { buildMusicContext } from './trackDelivery';

/**
 * Handles Telegram Inline Mode (`@botname Kordhell`) in any chat.
 * Serves cached Telegram file_id audio files natively and offers 1-tap lookup for uncached tracks.
 */
export async function handleInlineQuery(
  api: TelegramApi,
  repo: Repository,
  settings: BotSettings,
  inlineQuery: TgInlineQuery
): Promise<void> {
  const user = await repo.upsertUser(inlineQuery.from, false);
  if (user.is_banned === 1) {
    await api.answerInlineQuery(inlineQuery.id, [], { cache_time: 10 });
    return;
  }

  const sub = await checkUserSubscription(api, repo, user, settings);
  if (!sub.allowed) {
    await api.answerInlineQuery(inlineQuery.id, [], {
      cache_time: 5,
      is_personal: true,
      button: {
        text: 'Подпишись на канал, чтобы искать треки',
        start_parameter: 'sub',
      },
    });
    return;
  }

  const query = inlineQuery.query.trim();
  const cached = await repo.searchCachedTracks(query, 15);
  const results: TgInlineQueryResult[] = [];

  for (const track of cached) {
    results.push({
      type: 'audio',
      id: `c_${track.cache_key.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 56)}`,
      audio_file_id: track.file_id,
      caption: formatTrackCaption(
        {
          title: track.title,
          artist: track.artist,
          duration: track.duration,
          quality: track.quality,
          provider: track.provider,
          fromCache: true,
          fileSize: track.file_size,
        },
        settings.defaultCaptionStyle,
        settings
      ),
      parse_mode: 'HTML',
    });
  }

  // If user typed a query with few cached matches, also run fast live search for discovery cards
  if (query.length >= 2 && results.length < 5) {
    const me = await api.getMe().catch(() => null);
    const botUsername = me?.username;
    const musicCtx = buildMusicContext(repo, settings, user.preferred_quality);
    const live = await searchAllProviders(query, settings.enabledProviders, musicCtx).catch(
      () => []
    );

    const p = settings.premiumEmojiEnabled;
    for (const item of live.slice(0, 6)) {
      const dur = item.duration > 0 ? formatDuration(item.duration) : '—:—';
      const deepLink = botUsername
        ? `https://t.me/${botUsername}?start=q_${encodeURIComponent(`${item.artist} ${item.title}`).slice(0, 50)}`
        : undefined;
      results.push({
        type: 'article',
        id: `l_${item.cacheKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 56)}`,
        title: `${item.artist} — ${item.title}`,
        description: `${dur} · ${item.quality} · Нажми, чтобы запросить аудио`,
        thumbnail_url: item.coverUrl ?? undefined,
        input_message_content: {
          message_text: [
            `${em('MUSIC', p)} <b>${escapeHtml(item.artist)}</b> — ${escapeHtml(item.title)}`,
            `<blockquote>${em('CLOCK', p)} <code>${dur}</code> · Напиши в чате <code>track ${escapeHtml(item.artist)} - ${escapeHtml(item.title)}</code></blockquote>`,
          ].join('\n'),
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        },
        reply_markup: deepLink
          ? {
              inline_keyboard: [
                [
                  makeBtn({
                    text: 'Скачать в боте',
                    emoji: 'DOWNLOAD_MUSIC',
                    premiumEnabled: p,
                    style: 'primary',
                    url: deepLink,
                  }),
                ],
              ],
            }
          : undefined,
      });
    }
  }

  await api.answerInlineQuery(inlineQuery.id, results.slice(0, 20), {
    cache_time: 20,
    is_personal: true,
  });
}
