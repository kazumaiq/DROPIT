import { describe, expect, it } from 'vitest';
import { parseTrackTrigger } from '../src/telegram/helpers';

describe('parseTrackTrigger', () => {
  it('detects `track <name>` and Russian aliases in group chats', () => {
    expect(
      parseTrackTrigger('track Kordhell - Murder In My Mind', {
        isPrivate: false,
        botUsername: 'dropit_bot',
      })
    ).toEqual({ kind: 'track', query: 'Kordhell - Murder In My Mind' });

    expect(
      parseTrackTrigger('Трек Ogryzek - Glory', {
        isPrivate: false,
      })
    ).toEqual({ kind: 'track', query: 'Ogryzek - Glory' });

    expect(
      parseTrackTrigger('поиск Mishashi sensei', {
        isPrivate: false,
      })
    ).toEqual({ kind: 'search', query: 'Mishashi sensei' });
  });

  it('detects slash commands and @bot mentions in group chats', () => {
    expect(
      parseTrackTrigger('/track@dropit_bot Kordhell', {
        isPrivate: false,
        botUsername: 'dropit_bot',
      })
    ).toEqual({ kind: 'track', query: 'Kordhell' });

    // Command addressed to another bot must be ignored
    expect(
      parseTrackTrigger('/track@other_bot Kordhell', {
        isPrivate: false,
        botUsername: 'dropit_bot',
      })
    ).toBeNull();

    expect(
      parseTrackTrigger('@dropit_bot Interworld Metamorphosis', {
        isPrivate: false,
        botUsername: 'dropit_bot',
      })
    ).toEqual({ kind: 'track', query: 'Interworld Metamorphosis' });
  });

  it('ignores regular conversation messages in group chats', () => {
    expect(parseTrackTrigger('привет всем в чате!', { isPrivate: false })).toBeNull();
    expect(parseTrackTrigger('как дела?', { isPrivate: false })).toBeNull();
  });

  it('respects disabled keyword triggers in groups while keeping /track working', () => {
    expect(
      parseTrackTrigger('track Kordhell', {
        isPrivate: false,
        allowKeywordTrigger: false,
      })
    ).toBeNull();

    expect(
      parseTrackTrigger('/track Kordhell', {
        isPrivate: false,
        allowKeywordTrigger: false,
      })
    ).toEqual({ kind: 'track', query: 'Kordhell' });
  });

  it('treats plain text in DM as a direct track search and detects SoundCloud & YouTube links', () => {
    expect(parseTrackTrigger('Kordhell Murder In My Mind', { isPrivate: true })).toEqual({
      kind: 'track',
      query: 'Kordhell Murder In My Mind',
    });

    expect(
      parseTrackTrigger('https://soundcloud.com/kordhell/murder-in-my-mind', {
        isPrivate: false,
      })
    ).toEqual({
      kind: 'url',
      query: 'https://soundcloud.com/kordhell/murder-in-my-mind',
    });

    expect(
      parseTrackTrigger('https://music.youtube.com/watch?v=kzmYou12345', {
        isPrivate: false,
      })
    ).toEqual({
      kind: 'url',
      query: 'https://music.youtube.com/watch?v=kzmYou12345',
    });

    expect(
      parseTrackTrigger('https://youtu.be/kzmYou12345', {
        isPrivate: false,
      })
    ).toEqual({
      kind: 'url',
      query: 'https://youtu.be/kzmYou12345',
    });
  });
});
