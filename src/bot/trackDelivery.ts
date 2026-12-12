import type { Repository } from '../db/repository';
import {
  downloadTrack,
  isRelevantTrackMatch,
  rescueSearchForCandidate,
  searchAllProviders,
  selectDiverseCandidates,
} from '../music/engine';
import { fetchLyrics } from '../music/lyrics';
import {
  SubrequestBudget,
  type MusicSearchContext,
  type TrackCandidate,
} from '../music/types';
import type { TelegramApi } from '../telegram/api';
import { sanitizeFilename } from '../telegram/helpers';
import type {
  AudioQuality,
  BotSettings,
  CaptionStyle,
  ChatRecord,
  TrackCacheRecord,
  UserRecord,
} from '../types';
import { em } from '../ui/emoji';
import {
  formatDownloadError,
  formatLyricsMessage,
  formatNotFound,
  formatSearchingStatus,
  formatSearchPicker,
  formatTrackCaption,
} from '../ui/formatters';
import { buildSearchPickerKeyboard, buildTrackActionsKeyboard } from '../ui/keyboards';
import { EPHEMERAL_PICKER_TTL_SEC, scheduleEphemeralMessage } from './cleanup';

export interface DeliveryContext {
  api: TelegramApi;
  repo: Repository;
  settings: BotSettings;
  user: UserRecord;
  chatId: number;
  chatType: string;
  chatRecord: ChatRecord | null;
  replyToMsgId?: number;
  messageThreadId?: number;
}

export function buildMusicContext(
  repo: Repository,
  settings: BotSettings,
  quality: AudioQuality,
  maxFetches = 36
): MusicSearchContext {
  return {
    getKv: (k) => repo.getKv(k),
    setKv: (k, v, ttl) => repo.setKv(k, v, ttl),
    deleteKv: (k) => repo.deleteKv(k),
    quality,
    customApiUrl: settings.customAudioApiUrl,
    budget: new SubrequestBudget(maxFetches),
  };
}

export function resolveCaptionStyle(ctx: DeliveryContext): CaptionStyle {
  if (ctx.chatType === 'private') {
    return ctx.user.caption_style ?? ctx.settings.defaultCaptionStyle;
  }
  return ctx.chatRecord?.caption_style ?? ctx.settings.defaultCaptionStyle;
}

function shouldAutoDeleteStatus(ctx: DeliveryContext): boolean {
  if (ctx.chatType !== 'private' && ctx.chatRecord) {
    return ctx.chatRecord.auto_delete_search === 1;
  }
  return ctx.settings.autoDeleteSearching;
}

/**
 * Sends a cached Telegram audio file_id instantly without re-downloading.
 */
export async function sendCachedTrack(
  ctx: DeliveryContext,
  cached: TrackCacheRecord,
  options: { query?: string; sessionId?: string } = {}
): Promise<boolean> {
  const style = resolveCaptionStyle(ctx);
  const isFav = await ctx.repo.isFavorite(ctx.user.id, cached.cache_key);
  const caption = formatTrackCaption(
    {
      title: cached.title,
      artist: cached.artist,
      duration: cached.duration,
      quality: cached.quality,
      provider: cached.provider,
      fromCache: true,
      fileSize: cached.file_size,
    },
    style,
    ctx.settings
  );

  const keyboard = buildTrackActionsKeyboard({
    cacheKeyHash: cached.cache_key.slice(0, 48),
    sessionId: options.sessionId,
    shareQuery: `${cached.artist} ${cached.title}`,
    isFavorite: isFav,
    showLyrics: true,
    settings: ctx.settings,
  });

  try {
    await ctx.api.sendAudio({
      chat_id: ctx.chatId,
      audio: cached.file_id,
      caption,
      duration: cached.duration || undefined,
      performer: cached.artist,
      title: cached.title,
      reply_markup: keyboard,
      ...(ctx.replyToMsgId
        ? {
            reply_parameters: {
              message_id: ctx.replyToMsgId,
              allow_sending_without_reply: true,
            },
          }
        : {}),
      ...(ctx.messageThreadId ? { message_thread_id: ctx.messageThreadId } : {}),
    });

    await Promise.all([
      ctx.repo.touchCachedTrack(cached.cache_key),
      ctx.repo.logDownload({
        userId: ctx.user.id,
        chatId: ctx.chatId,
        chatType: ctx.chatType,
        query: options.query || `${cached.artist} - ${cached.title}`,
        title: cached.title,
        artist: cached.artist,
        provider: cached.provider,
        fromCache: true,
      }),
    ]);

    return true;
  } catch (err) {
    // Cached file_id might have become invalid — purge it so caller falls back cleanly
    await ctx.repo.deleteCachedTrack(cached.cache_key);
    await ctx.repo.logError(
      'send_cached_audio',
      `Cached file_id failed for ${cached.cache_key}`,
      err instanceof Error ? err.message : String(err)
    );
    return false;
  }
}

/**
 * Downloads a TrackCandidate and sends it to Telegram, caching the resulting file_id in D1.
 */
async function downloadAndSendCandidate(
  ctx: DeliveryContext,
  candidate: TrackCandidate,
  query: string,
  sessionId?: string,
  sharedMusicCtx?: MusicSearchContext
): Promise<boolean> {
  // Check exact cacheKey hit first (skip legacy M4A entries so delivery stays strictly MP3)
  const cached = await ctx.repo.getCachedTrackByKey(candidate.cacheKey);
  if (cached) {
    if (cached.quality.toUpperCase().includes('M4A')) {
      await ctx.repo.deleteCachedTrack(cached.cache_key);
    } else {
      const ok = await sendCachedTrack(ctx, cached, { query, sessionId });
      if (ok) return true;
    }
  }

  const musicCtx =
    sharedMusicCtx ?? buildMusicContext(ctx.repo, ctx.settings, ctx.user.preferred_quality);
  const downloaded = await downloadTrack(candidate, musicCtx);
  if (!downloaded) return false;
  // Strictly enforce MP3 output when not explicitly using optional M4A JioSaavn source
  if (downloaded.ext !== 'mp3' && candidate.provider !== 'jiosaavn') {
    return false;
  }

  const style = resolveCaptionStyle(ctx);
  const isFav = await ctx.repo.isFavorite(ctx.user.id, candidate.cacheKey);
  const caption = formatTrackCaption(
    {
      title: candidate.title,
      artist: candidate.artist,
      duration: candidate.duration,
      quality: downloaded.quality,
      provider: candidate.provider,
      fromCache: false,
      fileSize: downloaded.size,
    },
    style,
    ctx.settings
  );

  const keyboard = buildTrackActionsKeyboard({
    cacheKeyHash: candidate.cacheKey.slice(0, 48),
    sessionId,
    shareQuery: `${candidate.artist} ${candidate.title}`,
    isFavorite: isFav,
    showLyrics: true,
    settings: ctx.settings,
  });

  const filename = `${sanitizeFilename(`${candidate.artist} - ${candidate.title}`)}.${downloaded.ext}`;

  await ctx.api.sendChatAction(ctx.chatId, 'upload_voice', ctx.messageThreadId);

  const sentMsg = await ctx.api.sendAudio({
    chat_id: ctx.chatId,
    audio: {
      data: downloaded.data,
      filename,
      mimeType: downloaded.mimeType,
    },
    thumbnail: downloaded.thumbnail,
    caption,
    duration: candidate.duration || undefined,
    performer: candidate.artist,
    title: candidate.title,
    reply_markup: keyboard,
    ...(ctx.replyToMsgId
      ? {
          reply_parameters: {
            message_id: ctx.replyToMsgId,
            allow_sending_without_reply: true,
          },
        }
      : {}),
    ...(ctx.messageThreadId ? { message_thread_id: ctx.messageThreadId } : {}),
  });

  const fileId = sentMsg.audio?.file_id;
  if (fileId) {
    const safeQuery = isRelevantTrackMatch(candidate, query)
      ? query
      : `${candidate.artist} ${candidate.title}`;
    await ctx.repo.saveCachedTrack({
      cacheKey: candidate.cacheKey,
      provider: candidate.provider,
      externalId: candidate.externalId,
      title: candidate.title,
      artist: candidate.artist,
      duration: sentMsg.audio?.duration || candidate.duration,
      quality: downloaded.quality,
      fileId,
      fileUniqueId: sentMsg.audio?.file_unique_id,
      fileSize: sentMsg.audio?.file_size || downloaded.size,
      coverUrl: candidate.coverUrl,
      sourceUrl: candidate.sourceUrl,
      query: safeQuery,
    });
  }

  await ctx.repo.logDownload({
    userId: ctx.user.id,
    chatId: ctx.chatId,
    chatType: ctx.chatType,
    query,
    title: candidate.title,
    artist: candidate.artist,
    provider: candidate.provider,
    fromCache: false,
  });

  return true;
}

/**
 * Instant Drop flow: `track Kordhell - Murder In My Mind` -> finds best match and immediately drops the audio!
 */
export async function deliverInstantTrack(ctx: DeliveryContext, query: string): Promise<void> {
  await ctx.repo.incrementUserSearch(ctx.user.id);

  // Tier 0: Direct normalized query hit in D1 Telegram file_id cache (MP3 only + strict relevance check)
  const isUrl = /^https?:\/\//i.test(query.trim());
  if (!isUrl) {
    const queryCached = await ctx.repo.findCachedTrackByQuery(query);
    if (queryCached) {
      if (
        queryCached.quality.toUpperCase().includes('M4A') ||
        !isRelevantTrackMatch(queryCached, query)
      ) {
        await ctx.repo.deleteCachedTrack(queryCached.cache_key);
      } else {
        const ok = await sendCachedTrack(ctx, queryCached, { query });
        if (ok) return;
      }
    }
  }

  // Send compact searching status
  await ctx.api.sendChatAction(ctx.chatId, 'upload_voice', ctx.messageThreadId);
  const statusMsg = await ctx.api.sendMessage({
    chat_id: ctx.chatId,
    text: formatSearchingStatus(query, ctx.settings, 'search'),
    disable_notification: true,
    ...(ctx.replyToMsgId
      ? {
          reply_parameters: {
            message_id: ctx.replyToMsgId,
            allow_sending_without_reply: true,
          },
        }
      : {}),
    ...(ctx.messageThreadId ? { message_thread_id: ctx.messageThreadId } : {}),
  });

  try {
    const musicCtx = buildMusicContext(ctx.repo, ctx.settings, ctx.user.preferred_quality);
    const results = await searchAllProviders(query, ctx.settings.enabledProviders, musicCtx);

    if (results.length === 0) {
      await ctx.api.editMessageText({
        chat_id: ctx.chatId,
        message_id: statusMsg.message_id,
        text: formatNotFound(query, ctx.settings),
      });
      await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
        ttlSec: EPHEMERAL_PICKER_TTL_SEC,
        kind: 'notice',
      });
      return;
    }

    const sessionId = await ctx.repo.createSearchSession(
      ctx.user.id,
      ctx.chatId,
      query,
      results
    );

    // Filter to genuinely relevant candidates for auto-drop (never auto-send a wrong artist/track!)
    const relevantResults = isUrl
      ? results
      : results.filter((t) => isRelevantTrackMatch(t, query));

    if (relevantResults.length === 0) {
      const perPage = ctx.settings.maxResultsPerPage;
      await ctx.api.editMessageText({
        chat_id: ctx.chatId,
        message_id: statusMsg.message_id,
        text: formatSearchPicker(query, results, 0, perPage, ctx.settings),
        reply_markup: buildSearchPickerKeyboard(sessionId, results.length, 0, perPage, ctx.settings),
      });
      await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
        ttlSec: EPHEMERAL_PICKER_TTL_SEC,
        kind: 'picker',
        replacePrevious: true,
      });
      return;
    }

    await ctx.api.editMessageText({
      chat_id: ctx.chatId,
      message_id: statusMsg.message_id,
      text: formatSearchingStatus(
        `${relevantResults[0].artist} — ${relevantResults[0].title}`,
        ctx.settings,
        'download'
      ),
    });

    // Resilient cross-provider MP3 download waterfall (strict 21s + 36-subrequest budget)
    const deadline = Date.now() + 21_000;
    const candidates = selectDiverseCandidates(relevantResults, 6);
    const triedKeys = new Set<string>();
    let ytFailedCount = 0;

    for (let i = 0; i < candidates.length; i++) {
      if (Date.now() > deadline || (musicCtx.budget && musicCtx.budget.remaining < 2)) break;
      const cand = candidates[i];
      if (!isUrl && !isRelevantTrackMatch(cand, query)) continue;
      if (cand.provider === 'youtube' && ytFailedCount >= 1) {
        continue;
      }
      triedKeys.add(cand.cacheKey);
      try {
        const sent = await downloadAndSendCandidate(ctx, cand, query, sessionId, musicCtx);
        if (sent) {
          if (shouldAutoDeleteStatus(ctx)) {
            await ctx.api.deleteMessage(ctx.chatId, statusMsg.message_id);
          }
          return;
        }
        if (cand.provider === 'youtube') ytFailedCount++;
      } catch (err) {
        if (cand.provider === 'youtube') ytFailedCount++;
        await ctx.repo.logError(
          'instant_drop',
          `Attempt ${i + 1} failed (${cand.provider})`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    // Relentless rescue search if we still have time & subrequest budget left
    if (Date.now() < deadline - 2_500 && (!musicCtx.budget || musicCtx.budget.remaining >= 6)) {
      const rescueCandidates = await rescueSearchForCandidate(
        relevantResults[0],
        ctx.settings.enabledProviders,
        musicCtx,
        triedKeys
      );
      for (const rescue of rescueCandidates.slice(0, 3)) {
        if (Date.now() > deadline || (musicCtx.budget && musicCtx.budget.remaining < 2)) break;
        if (!isUrl && !isRelevantTrackMatch(rescue, query)) continue;
        try {
          const sent = await downloadAndSendCandidate(ctx, rescue, query, sessionId, musicCtx);
          if (sent) {
            if (shouldAutoDeleteStatus(ctx)) {
              await ctx.api.deleteMessage(ctx.chatId, statusMsg.message_id);
            }
            return;
          }
        } catch (err) {
          await ctx.repo.logError(
            'instant_drop_rescue',
            `Rescue attempt failed (${rescue.provider})`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
    }

    // If all automatic downloads failed, show interactive picker so user can try other sources
    const perPage = ctx.settings.maxResultsPerPage;
    await ctx.api.editMessageText({
      chat_id: ctx.chatId,
      message_id: statusMsg.message_id,
      text:
        formatDownloadError(query, ctx.settings) +
        '\n\n' +
        formatSearchPicker(query, results, 0, perPage, ctx.settings),
      reply_markup: buildSearchPickerKeyboard(sessionId, results.length, 0, perPage, ctx.settings),
    });
    await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
      ttlSec: EPHEMERAL_PICKER_TTL_SEC,
      kind: 'picker',
      replacePrevious: true,
    });
  } catch (err) {
    await ctx.repo.logError(
      'instant_drop',
      `Unhandled error for query "${query}"`,
      err instanceof Error ? err.message : String(err)
    );
    await ctx.api.editMessageText({
      chat_id: ctx.chatId,
      message_id: statusMsg.message_id,
      text: formatDownloadError(query, ctx.settings),
    });
    await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
      ttlSec: EPHEMERAL_PICKER_TTL_SEC,
      kind: 'notice',
    });
  }
}

/**
 * Interactive Search Picker flow: `поиск Kordhell` / `/search Kordhell` -> shows numbered track list.
 */
export async function openSearchPicker(ctx: DeliveryContext, query: string): Promise<void> {
  await ctx.repo.incrementUserSearch(ctx.user.id);
  await ctx.api.sendChatAction(ctx.chatId, 'typing', ctx.messageThreadId);

  const statusMsg = await ctx.api.sendMessage({
    chat_id: ctx.chatId,
    text: formatSearchingStatus(query, ctx.settings, 'search'),
    disable_notification: true,
    ...(ctx.replyToMsgId
      ? {
          reply_parameters: {
            message_id: ctx.replyToMsgId,
            allow_sending_without_reply: true,
          },
        }
      : {}),
    ...(ctx.messageThreadId ? { message_thread_id: ctx.messageThreadId } : {}),
  });

  try {
    const musicCtx = buildMusicContext(ctx.repo, ctx.settings, ctx.user.preferred_quality);
    const results = await searchAllProviders(query, ctx.settings.enabledProviders, musicCtx);

    if (results.length === 0) {
      await ctx.api.editMessageText({
        chat_id: ctx.chatId,
        message_id: statusMsg.message_id,
        text: formatNotFound(query, ctx.settings),
      });
      await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
        ttlSec: EPHEMERAL_PICKER_TTL_SEC,
        kind: 'notice',
      });
      return;
    }

    const sessionId = await ctx.repo.createSearchSession(
      ctx.user.id,
      ctx.chatId,
      query,
      results
    );
    const perPage = ctx.settings.maxResultsPerPage;

    await ctx.api.editMessageText({
      chat_id: ctx.chatId,
      message_id: statusMsg.message_id,
      text: formatSearchPicker(query, results, 0, perPage, ctx.settings),
      reply_markup: buildSearchPickerKeyboard(sessionId, results.length, 0, perPage, ctx.settings),
    });
    await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
      ttlSec: EPHEMERAL_PICKER_TTL_SEC,
      kind: 'picker',
      replacePrevious: true,
    });
  } catch (err) {
    await ctx.repo.logError(
      'search_picker',
      `Search failed for "${query}"`,
      err instanceof Error ? err.message : String(err)
    );
    await ctx.api.editMessageText({
      chat_id: ctx.chatId,
      message_id: statusMsg.message_id,
      text: formatDownloadError(query, ctx.settings),
    });
    await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
      ttlSec: EPHEMERAL_PICKER_TTL_SEC,
      kind: 'notice',
    });
  }
}

/**
 * Delivers a specific candidate chosen from a search session picker.
 * Tries primary candidate -> same-song mirrors -> cross-provider rescue MP3 search under a 21s & 36-subrequest budget.
 */
export async function deliverSessionTrack(
  ctx: DeliveryContext,
  sessionId: string,
  index: number
): Promise<boolean> {
  const session = await ctx.repo.getSearchSession<TrackCandidate>(sessionId);
  if (!session || index < 0 || index >= session.results.length) {
    return false;
  }

  const candidate = session.results[index];
  const statusMsg = await ctx.api.sendMessage({
    chat_id: ctx.chatId,
    text: formatSearchingStatus(`${candidate.artist} — ${candidate.title}`, ctx.settings, 'download'),
    disable_notification: true,
    ...(ctx.messageThreadId ? { message_thread_id: ctx.messageThreadId } : {}),
  });

  const deadline = Date.now() + 21_000;
  const musicCtx = buildMusicContext(ctx.repo, ctx.settings, ctx.user.preferred_quality);

  try {
    const mirrors = candidate.meta?.mirrors ?? [];
    // If user clicked a YouTube entry that has a direct-MP3 mirror, try the direct MP3 mirror first!
    const attempts =
      candidate.provider === 'youtube'
        ? [...mirrors.filter((m) => m.provider !== 'youtube'), candidate]
        : [candidate, ...mirrors];

    const triedKeys = new Set<string>();
    for (const attempt of attempts) {
      if (Date.now() > deadline || (musicCtx.budget && musicCtx.budget.remaining < 2)) break;
      triedKeys.add(attempt.cacheKey);
      const ok = await downloadAndSendCandidate(ctx, attempt, session.query, sessionId, musicCtx);
      if (ok) {
        if (shouldAutoDeleteStatus(ctx)) {
          await ctx.api.deleteMessage(ctx.chatId, statusMsg.message_id);
        }
        return true;
      }
    }

    // Primary + mirrors failed -> relentlessly search alternate MP3 providers within remaining budget
    if (Date.now() < deadline - 2_500 && (!musicCtx.budget || musicCtx.budget.remaining >= 6)) {
      const rescueCandidates = await rescueSearchForCandidate(
        candidate,
        ctx.settings.enabledProviders,
        musicCtx,
        triedKeys
      );
      const candidateMatchQuery = `${candidate.artist} - ${candidate.title}`;
      for (const rescue of rescueCandidates.slice(0, 3)) {
        if (Date.now() > deadline || (musicCtx.budget && musicCtx.budget.remaining < 2)) break;
        if (!isRelevantTrackMatch(rescue, candidateMatchQuery)) continue;
        const ok = await downloadAndSendCandidate(ctx, rescue, session.query, sessionId, musicCtx);
        if (ok) {
          if (shouldAutoDeleteStatus(ctx)) {
            await ctx.api.deleteMessage(ctx.chatId, statusMsg.message_id);
          }
          return true;
        }
      }
    }

    await ctx.api.editMessageText({
      chat_id: ctx.chatId,
      message_id: statusMsg.message_id,
      text: formatDownloadError(`${candidate.artist} — ${candidate.title}`, ctx.settings),
    });
    await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
      ttlSec: EPHEMERAL_PICKER_TTL_SEC,
      kind: 'notice',
    });
    return false;
  } catch (err) {
    await ctx.repo.logError(
      'session_pick',
      `Failed downloading ${candidate.cacheKey}`,
      err instanceof Error ? err.message : String(err)
    );
    await ctx.api.editMessageText({
      chat_id: ctx.chatId,
      message_id: statusMsg.message_id,
      text: formatDownloadError(`${candidate.artist} — ${candidate.title}`, ctx.settings),
    });
    await scheduleEphemeralMessage(ctx.api, ctx.repo, ctx.chatId, statusMsg.message_id, {
      ttlSec: EPHEMERAL_PICKER_TTL_SEC,
      kind: 'notice',
    });
    return false;
  }
}

/**
 * Handles the "Текст" (Lyrics) button under an audio message.
 */
export async function handleLyricsButton(
  ctx: DeliveryContext,
  cacheKey: string,
  callbackId: string
): Promise<void> {
  if (!ctx.settings.lyricsEnabled) {
    await ctx.api.answerCallbackQuery(callbackId, { text: 'Тексты песен отключены', show_alert: false });
    return;
  }

  const track = await ctx.repo.getCachedTrackByKey(cacheKey);
  if (!track) {
    await ctx.api.answerCallbackQuery(callbackId, { text: 'Трек не найден в кэше', show_alert: false });
    return;
  }

  await ctx.api.answerCallbackQuery(callbackId, { text: 'Ищу текст трека…' });
  const lyrics = await fetchLyrics(track.artist, track.title);
  const p = ctx.settings.premiumEmojiEnabled;

  if (!lyrics) {
    await ctx.api.sendMessage({
      chat_id: ctx.chatId,
      text: `${em('CROSS', p)} Текст для <b>${track.artist} — ${track.title}</b> не найден.`,
      ...(ctx.replyToMsgId
        ? {
            reply_parameters: {
              message_id: ctx.replyToMsgId,
              allow_sending_without_reply: true,
            },
          }
        : {}),
      ...(ctx.messageThreadId ? { message_thread_id: ctx.messageThreadId } : {}),
    });
    return;
  }

  await ctx.api.sendMessage({
    chat_id: ctx.chatId,
    text: formatLyricsMessage(track.artist, track.title, lyrics, ctx.settings),
    ...(ctx.replyToMsgId
      ? {
          reply_parameters: {
            message_id: ctx.replyToMsgId,
            allow_sending_without_reply: true,
          },
        }
      : {}),
    ...(ctx.messageThreadId ? { message_thread_id: ctx.messageThreadId } : {}),
  });
}
