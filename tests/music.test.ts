import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deduplicateTracks,
  scoreTrackCandidate,
  searchAllProviders,
  selectDiverseCandidates,
} from '../src/music/engine';
import { cleanSearchQuery } from '../src/music/metadata';
import { parseDurationString, parseHitmotopHtml } from '../src/music/providers/hitmotop';
import { parseMp3xaHtml } from '../src/music/providers/mp3xa';
import { parseMuzmoHtml } from '../src/music/providers/muzmo';
import { parseMuzofondHtml } from '../src/music/providers/muzofond';
import { parseSkySoundHtml } from '../src/music/providers/skysound';
import { downloadHlsMp3 } from '../src/music/providers/soundcloud';
import {
  extractYouTubeVideoId,
  parseYouTubeMusicSearch,
  parseYouTubeWebSearch,
} from '../src/music/providers/youtube';
import {
  isValidAudioBytes,
  splitArtistAndTitle,
  type MusicSearchContext,
  type TrackCandidate,
} from '../src/music/types';

function createMemoryMusicCtx(): MusicSearchContext {
  const store = new Map<string, string>();
  return {
    getKv: async (k) => store.get(k) ?? null,
    setKv: async (k, v) => {
      store.set(k, v);
    },
    deleteKv: async (k) => {
      store.delete(k);
    },
    quality: 'auto',
  };
}

describe('Music search engine & parsers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('splits Artist - Title cleanly when uploader combines them', () => {
    expect(splitArtistAndTitle('Kordhell - Murder In My Mind', 'Phonk Uploads')).toEqual({
      artist: 'Kordhell',
      title: 'Murder In My Mind',
    });

    expect(splitArtistAndTitle('Glory (Slowed)', 'Ogryzek')).toEqual({
      artist: 'Ogryzek',
      title: 'Glory (Slowed)',
    });
  });

  it('parses Hitmotop HTML track list with data-musmeta and durations', () => {
    const html = `
      <ul>
        <li class="tracks__item track mustoggler" data-musmeta='{"id":"991","artist":"Kordhell","title":"Murder In My Mind","url":"https://rus.hitmotop.com/get/music/kordhell.mp3","img":"https://rus.hitmotop.com/cover/991.jpg"}'>
          <div class="track__fulltime">02:25</div>
        </li>
      </ul>
    `;
    const parsed = parseHitmotopHtml(html, 'https://rus.hitmotop.com', 5);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].artist).toBe('Kordhell');
    expect(parsed[0].title).toBe('Murder In My Mind');
    expect(parsed[0].duration).toBe(145);
    expect(parsed[0].streamUrl).toBe('https://rus.hitmotop.com/get/music/kordhell.mp3');
    expect(parseDurationString('1:02:05')).toBe(3725);
  });

  it('parses YouTube Music WEB_REMIX and YouTube Web InnerTube responses + URLs', () => {
    expect(extractYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=123')).toBe(
      'dQw4w9WgXcQ'
    );
    expect(extractYouTubeVideoId('https://youtu.be/AbCdEf12345?t=10')).toBe('AbCdEf12345');
    expect(extractYouTubeVideoId('https://www.youtube.com/shorts/ZyXwVu98765')).toBe('ZyXwVu98765');

    const ytmJson = {
      contents: {
        tabbedSearchResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  sectionListRenderer: {
                    contents: [
                      {
                        musicShelfRenderer: {
                          contents: [
                            {
                              musicResponsiveListItemRenderer: {
                                flexColumns: [
                                  {
                                    musicResponsiveListItemFlexColumnRenderer: {
                                      text: {
                                        runs: [
                                          {
                                            text: 'You',
                                            navigationEndpoint: {
                                              watchEndpoint: { videoId: 'kzmYou12345' },
                                            },
                                          },
                                        ],
                                      },
                                    },
                                  },
                                  {
                                    musicResponsiveListItemFlexColumnRenderer: {
                                      text: {
                                        runs: [
                                          { text: 'Song' },
                                          { text: ' • ' },
                                          { text: 'kazumaiq' },
                                          { text: ' • ' },
                                          { text: '12K plays' },
                                          { text: ' • ' },
                                          { text: '2:02' },
                                        ],
                                      },
                                    },
                                  },
                                ],
                                thumbnail: {
                                  musicThumbnailRenderer: {
                                    thumbnail: {
                                      thumbnails: [
                                        { url: 'https://lh3.googleusercontent.com/abc=w120-h120-l90-rj' },
                                      ],
                                    },
                                  },
                                },
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    };

    const ytmTracks = parseYouTubeMusicSearch(ytmJson, 5);
    expect(ytmTracks).toHaveLength(1);
    expect(ytmTracks[0]).toMatchObject({
      cacheKey: 'yt:kzmYou12345',
      provider: 'youtube',
      artist: 'kazumaiq',
      title: 'You',
      duration: 122,
      coverUrl: 'https://lh3.googleusercontent.com/abc=w500-h500-l90-rj',
    });

    const ytWebJson = {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        videoRenderer: {
                          videoId: 'fresh123456',
                          title: { runs: [{ text: 'kazumaiq - You (Official Audio)' }] },
                          ownerText: { runs: [{ text: 'kazumaiq - Topic' }] },
                          lengthText: { simpleText: '2:02' },
                        },
                      },
                      {
                        videoRenderer: {
                          videoId: 'liveStream9',
                          title: { runs: [{ text: '24/7 Lofi Stream' }] },
                          ownerText: { runs: [{ text: 'Radio' }] },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };

    const ytWebTracks = parseYouTubeWebSearch(ytWebJson, 5);
    expect(ytWebTracks).toHaveLength(1);
    expect(ytWebTracks[0]).toMatchObject({
      cacheKey: 'yt:fresh123456',
      artist: 'kazumaiq',
      title: 'You',
      duration: 122,
    });
  });

  it('parses SkySound7, Muzofond, MP3XA, and Muzmo HTML responses cleanly', () => {
    const skyHtml = `
      <div class="track" data-url="https://cdn.skysound7.net/audio/you.mp3">
        <a title="Скачать kazumaiq - You">DL</a>
      </div>
    `;
    const sky = parseSkySoundHtml(skyHtml, 5);
    expect(sky).toHaveLength(1);
    expect(sky[0]).toMatchObject({
      provider: 'skysound',
      artist: 'kazumaiq',
      title: 'You',
      streamUrl: 'https://cdn.skysound7.net/audio/you.mp3',
    });

    const mfHtml = `
      <ul>
        <li class="item" data-id="77" data-duration="122">
          <span data-url="https://dl.muzofond.fm/track/you.mp3"></span>
          <span class="artist">kazumaiq</span>
          <span class="track">You</span>
        </li>
      </ul>
    `;
    const mf = parseMuzofondHtml(mfHtml, 5);
    expect(mf).toHaveLength(1);
    expect(mf[0]).toMatchObject({
      provider: 'muzofond',
      artist: 'kazumaiq',
      title: 'You',
      duration: 122,
      streamUrl: 'https://dl.muzofond.fm/track/you.mp3',
    });

    const mxHtml = `
      <div class="plyr-item" data-url="https://cdn.mp3xa.me/files/you.mp3">
        <div class="name"><a href="/a">kazumaiq</a></div>
        <div class="song_name"><a href="/s">You</a></div>
        <span class="duration">02:02</span>
      </div>
    `;
    const mx = parseMp3xaHtml(mxHtml, 5);
    expect(mx).toHaveLength(1);
    expect(mx[0]).toMatchObject({
      provider: 'mp3xa',
      artist: 'kazumaiq',
      title: 'You',
      duration: 122,
      streamUrl: 'https://cdn.mp3xa.me/files/you.mp3',
    });

    const mzHtml = `
      <div data-file="/get/track/123.mp3" data-title="kazumaiq - You"></div>
    `;
    const mz = parseMuzmoHtml(mzHtml, 5);
    expect(mz).toHaveLength(1);
    expect(mz[0]).toMatchObject({
      provider: 'muzmo',
      artist: 'kazumaiq',
      title: 'You',
      streamUrl: 'https://rmr.muzmo.cc/get/track/123.mp3',
    });
  });

  it('validates real audio magic bytes and rejects fake HTML/text payloads', () => {
    const id3Mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0, 0, 0]);
    const syncMp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]);
    const m4a = new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    const htmlErr = new TextEncoder().encode('<!DOCTYPE html><html><body>Access Denied</body></html>');
    const failText = new TextEncoder().encode('fail - invalid mp3 stream response');

    expect(isValidAudioBytes(id3Mp3)).toBe(true);
    expect(isValidAudioBytes(syncMp3)).toBe(true);
    expect(isValidAudioBytes(m4a)).toBe(true);
    expect(isValidAudioBytes(htmlErr)).toBe(false);
    expect(isValidAudioBytes(failText)).toBe(false);
  });

  it('ranks exact full tracks above previews and unwanted remixes, while preserving cross-provider mirrors', () => {
    const fullOriginal: TrackCandidate = {
      cacheKey: 'yt:1',
      provider: 'youtube',
      externalId: '1',
      artist: 'Kordhell',
      title: 'Murder In My Mind',
      duration: 145,
      quality: 'M4A HQ',
      coverUrl: null,
      sourceUrl: null,
      streamUrl: null,
      isPreview: false,
    };
    const previewTrack: TrackCandidate = {
      ...fullOriginal,
      cacheKey: 'sc:2',
      provider: 'soundcloud',
      externalId: '2',
      duration: 30,
      isPreview: true,
    };
    const slowedVersion: TrackCandidate = {
      ...fullOriginal,
      cacheKey: 'sk:3',
      provider: 'skysound',
      externalId: '3',
      title: 'Murder In My Mind (Slowed)',
    };
    const duplicateOriginal: TrackCandidate = {
      ...fullOriginal,
      cacheKey: 'mf:4',
      provider: 'muzofond',
      externalId: '4',
    };

    const order: Array<'youtube' | 'skysound' | 'muzofond' | 'soundcloud'> = [
      'youtube',
      'skysound',
      'muzofond',
      'soundcloud',
    ];
    const sFull = scoreTrackCandidate(fullOriginal, 'Kordhell Murder In My Mind', order);
    const sPrev = scoreTrackCandidate(previewTrack, 'Kordhell Murder In My Mind', order);
    const sSlow = scoreTrackCandidate(slowedVersion, 'Kordhell Murder In My Mind', order);

    expect(sFull).toBeGreaterThan(sPrev);
    expect(sFull).toBeGreaterThan(sSlow);

    // When user specifically searches "slowed", slowed version gets boosted
    const sSlowQuery = scoreTrackCandidate(slowedVersion, 'Kordhell Murder In My Mind slowed', order);
    const sOrigSlowQuery = scoreTrackCandidate(fullOriginal, 'Kordhell Murder In My Mind slowed', order);
    expect(sSlowQuery).toBeGreaterThan(sOrigSlowQuery);

    const deduped = deduplicateTracks([fullOriginal, duplicateOriginal, slowedVersion]);
    expect(deduped).toHaveLength(2);
    expect(deduped.map((t) => t.cacheKey)).toEqual(['yt:1', 'sk:3']);
    // Exact same-song mirror from Muzofond is attached to the primary YouTube result
    expect(deduped[0].meta?.mirrors?.map((m) => m.cacheKey)).toEqual(['mf:4']);

    // selectDiverseCandidates prioritizes same-song mirrors before moving to other songs
    const failoverOrder = selectDiverseCandidates(deduped, 3);
    expect(failoverOrder.map((t) => t.cacheKey)).toEqual(['yt:1', 'mf:4', 'sk:3']);
  });

  it('cleans dash queries, enriches MP3 art from Deezer/iTunes, and finds reversed "You - kazumaiq"', async () => {
    expect(cleanSearchQuery('You - kazumaiq')).toBe('You kazumaiq');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('api.deezer.com/search')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                title: 'You',
                duration: 122,
                rank: 250000,
                artist: { name: 'kazumaiq' },
                album: { cover_big: 'https://cdn-images.dzcdn.net/images/cover/you500.jpg' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('itunes.apple.com/search')) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (url.includes('skysound7.net/search')) {
        // Simulate MP3 site only returning results when queried in canonical `kazumaiq You` order
        if (decodeURIComponent(url).includes('kazumaiq You')) {
          return new Response(
            `<div data-url="https://cdn.skysound7.net/kazumaiq-you.mp3" title="Скачать kazumaiq - You"></div>`,
            { status: 200 }
          );
        }
        return new Response('<html>empty</html>', { status: 200 });
      }
      return new Response('', { status: 404 });
    });

    const results = await searchAllProviders(
      'You - kazumaiq',
      ['skysound'],
      createMemoryMusicCtx()
    );

    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      provider: 'skysound',
      artist: 'kazumaiq',
      title: 'You',
      duration: 122,
      coverUrl: 'https://cdn-images.dzcdn.net/images/cover/you500.jpg',
    });
  });

  it('concatenates SoundCloud HLS MP3 segments into a contiguous byte buffer', async () => {
    const playlist = `#EXTM3U
#EXTINF:10.0,
https://cdn.example.com/seg1.mp3
#EXTINF:10.0,
https://cdn.example.com/seg2.mp3
#EXT-X-ENDLIST`;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('.m3u8')) {
        return new Response(playlist, { status: 200 });
      }
      if (url.endsWith('seg1.mp3')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }
      if (url.endsWith('seg2.mp3')) {
        return new Response(new Uint8Array([5, 6, 7]), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const bytes = await downloadHlsMp3('https://cdn.example.com/playlist.m3u8');
    expect(bytes).not.toBeNull();
    expect(Array.from(bytes!)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});
