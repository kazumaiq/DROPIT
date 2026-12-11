import { describe, expect, it } from 'vitest';
import {
  em,
  EMOJI,
  makeBtn,
  stripCustomEmojiHtml,
  stripKeyboardPremium,
} from '../src/ui/emoji';

describe('Premium Custom Emoji system', () => {
  it('stores valid numeric 19-digit Telegram custom emoji IDs and fallbacks', () => {
    for (const [key, def] of Object.entries(EMOJI)) {
      expect(def.id, `Invalid ID for ${key}`).toMatch(/^\d{18,20}$/);
      expect(def.fallback.length, `Missing fallback for ${key}`).toBeGreaterThan(0);
    }
    // Spot-check key IDs supplied by @kazumaiq
    expect(EMOJI.TELEGRAM.id).toBe('6028346797368283073');
    expect(EMOJI.MUSIC.id).toBe('5938473438468378529');
    expect(EMOJI.DOWNLOAD_MUSIC.id).toBe('6037364759811068375');
    expect(EMOJI.CROWN.id).toBe('5805553606635559688');
    expect(EMOJI.CHECK.id).toBe('5774022692642492953');
    expect(EMOJI.LOCK_STAR.id).toBe('5776227595708273495');
  });

  it('renders <tg-emoji> HTML when enabled and falls back cleanly when disabled', () => {
    const html = em('MUSIC', true);
    expect(html).toBe('<tg-emoji emoji-id="5938473438468378529">🎶</tg-emoji>');
    expect(em('MUSIC', false)).toBe('🎶');
    expect(stripCustomEmojiHtml(`Трек ${html} готов`)).toBe('Трек 🎶 готов');
  });

  it('builds Bot API 9.4+ inline buttons with icon_custom_emoji_id and style, and strips cleanly on fallback', () => {
    const btn = makeBtn({
      text: 'Подписаться',
      emoji: 'TELEGRAM',
      premiumEnabled: true,
      style: 'primary',
      url: 'https://t.me/kazumaiqq',
    });

    expect(btn.text).toBe('Подписаться');
    expect(btn.icon_custom_emoji_id).toBe('6028346797368283073');
    expect(btn.style).toBe('primary');

    const stripped = stripKeyboardPremium([[btn]]);
    expect(stripped[0][0].icon_custom_emoji_id).toBeUndefined();
    expect(stripped[0][0].style).toBeUndefined();
    expect(stripped[0][0].text).toBe('✈️ Подписаться');
  });
});
