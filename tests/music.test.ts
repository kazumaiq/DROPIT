import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeQuery } from '../src/db/repository';
import {
  deduplicateTracks,
  isRelevantTrackMatch,
  rescueSearchForCandidate,
  scoreTrackCandidate,
  searchAllProviders,
  selectDiverseCandidates,
} from '../src/music/engine';
import { cleanSearchQuery } from '../src/music/metadata';
import { parseDriveMusicHtml } from '../src/music/providers/drivemusic';
import { parseDurationString, parseHitmotopHtml } from '../src/music/providers/hitmotop';
import { parseMorsMusicHtml } from '../src/music/providers/morsmusic';
import {
  downloadViaGdStudio,
  downloadViaOdesliBridge,
  gdStudioMd5,
  makeGdStudioSign,
} from '../src/music/providers/mp3bridges';
import { parseMp3xaHtml } from '../src/music/providers/mp3xa';
import { parseMuzmoHtml } from '../src/music/providers/muzmo';
import { parseMuzofondHtml } from '../src/music/providers/muzofond';
import { parseSkySoundHtml } from '../src/music/providers/skysound';
import { downloadHlsMp3 } from '../src/music/providers/soundcloud';
import {
  decryptSaveTubePayload,
  downloadYouTubeTrack,
  extractYouTubeVideoId,
  parseYouTubeMusicSearch,
  parseYouTubeWebSearch,
  raceAbortableWave,
} from '../src/music/providers/youtube';
import {
  isValidAudioBytes,
  isValidMp3Bytes,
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

    // selectDiverseCandidates tries direct-MP3 same-song mirror (mf:4) BEFORE YouTube (yt:1)
    const failoverOrder = selectDiverseCandidates(deduped, 3);
    expect(failoverOrder.map((t) => t.cacheKey)).toEqual(['mf:4', 'yt:1', 'sk:3']);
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

  it('strictly separates real MP3 bytes from M4A, ADTS AAC, HTML, and JSON', () => {
    const id3Mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0, 0, 0]);
    const paddedMp3 = new Uint8Array([0x00, 0x00, 0xff, 0xfb, 0x90, 0x00, 0, 0, 0, 0, 0, 0]);
    const adtsAac = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0, 0, 0, 0, 0, 0, 0, 0]);
    const m4a = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    const jsonErr = new TextEncoder().encode('{"error":"rate_limited"}');

    expect(isValidMp3Bytes(id3Mp3)).toBe(true);
    expect(isValidMp3Bytes(paddedMp3)).toBe(true);
    expect(isValidMp3Bytes(adtsAac)).toBe(false);
    expect(isValidMp3Bytes(m4a)).toBe(false);
    expect(isValidMp3Bytes(jsonErr)).toBe(false);
  });

  it('parses DriveMusic and MorsMusic HTML responses cleanly', () => {
    const dmHtml = `
      <div class="music-popular__item">
        <button data-url="/dl/oxbridge-loqo.mp3"></button>
        <a class="popular-play-author" href="/song/1">LOQO</a>
        <div class="popular-play-composition"><a href="/artist/1">OXBRIDGE</a></div>
        <span>02:14</span>
      </div>
    `;
    const dm = parseDriveMusicHtml(dmHtml, 'https://drivemusic.me', 5);
    expect(dm).toHaveLength(1);
    expect(dm[0]).toMatchObject({
      provider: 'drivemusic',
      artist: 'OXBRIDGE',
      title: 'LOQO',
      duration: 134,
      streamUrl: 'https://drivemusic.me/dl/oxbridge-loqo.mp3',
    });

    const mmHtml = `
      <div class="track mustoggler">
        <div class="track-info">
          <a class="media-link media-artist" href="/a">OXBRIDGE</a>
          <a class="media-link media-name" href="/s">LOQO</a>
        </div>
        <div class="track-time">02:14</div>
        <div class="track-control">
          <a class="track-download" href="/load/998877/oxbridge-loqo.mp3"></a>
        </div>
      </div>
    `;
    const mm = parseMorsMusicHtml(mmHtml, 'https://ruo.morsmusic.org', 5);
    expect(mm).toHaveLength(1);
    expect(mm[0]).toMatchObject({
      provider: 'morsmusic',
      artist: 'OXBRIDGE',
      title: 'LOQO',
      duration: 134,
      streamUrl: 'https://ruo.morsmusic.org/load/998877/oxbridge-loqo.mp3',
    });
  });

  it('decrypts SaveTube AES-128-CBC payloads using Web Crypto API', async () => {
    const keyHex = 'C5D58EF67A7584E4A29F6C35BBC4EB12';
    const keyBytes = new Uint8Array(keyHex.match(/.{2}/g)!.map((h) => Number.parseInt(h, 16)));
    const iv = new Uint8Array(16).fill(7);
    const plain = new TextEncoder().encode(
      JSON.stringify({ key: 'st-key-99', title: 'OXBRIDGE - LOQO', audio_formats: [{ quality: '128' }] })
    );
    const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, [
      'encrypt',
    ]);
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, cryptoKey, plain));
    const combined = new Uint8Array(iv.byteLength + cipher.byteLength);
    combined.set(iv, 0);
    combined.set(cipher, iv.byteLength);
    const b64 = btoa(String.fromCharCode(...combined));

    const decoded = await decryptSaveTubePayload(b64);
    expect(decoded).toMatchObject({ key: 'st-key-99', title: 'OXBRIDGE - LOQO' });
  });

  it('downloads YouTube tracks strictly as MP3 via racing converter failover', async () => {
    const validMp3 = new Uint8Array(15_000);
    validMp3.set([0x49, 0x44, 0x33, 0x03, 0x00, 0x00], 0); // ID3v2 header

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      // cnv.cx fails, savetube fails, cnvmp3 succeeds with cached 320k MP3
      if (url.includes('cnvmp3.com/check_database.php')) {
        return Response.json({
          success: true,
          data: { server_path: 'https://cdn.cnvmp3.com/file/loqo.mp3' },
        });
      }
      if (url === 'https://cdn.cnvmp3.com/file/loqo.mp3') {
        return new Response(validMp3, {
          status: 200,
          headers: { 'content-type': 'audio/mpeg' },
        });
      }
      return new Response('unavailable', { status: 503 });
    });

    const ytCandidate: TrackCandidate = {
      cacheKey: 'yt:ykF-c68qTaI',
      provider: 'youtube',
      externalId: 'ykF-c68qTaI',
      artist: 'OXBRIDGE, Maklsh',
      title: 'LOQO',
      duration: 134,
      quality: 'MP3 320k',
      coverUrl: null,
      sourceUrl: 'https://music.youtube.com/watch?v=ykF-c68qTaI',
      streamUrl: null,
    };

    const audio = await downloadYouTubeTrack(ytCandidate, 'auto');
    expect(audio).not.toBeNull();
    expect(audio!.ext).toBe('mp3');
    expect(audio!.mimeType).toBe('audio/mpeg');
    expect(audio!.quality).toBe('MP3 320k');
    expect(audio!.size).toBe(15_000);
  });

  it('runs cross-provider rescue search with simplified artist when primary track host fails', async () => {
    expect(cleanSearchQuery('OXBRIDGE, Maklsh - LOQO')).toBe('OXBRIDGE Maklsh LOQO');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('drivemusic.me') && decodeURIComponent(url).includes('OXBRIDGE LOQO')) {
        return new Response(
          `<div class="music-popular__item">
            <button data-url="https://cdn.drivemusic.me/oxbridge-loqo.mp3"></button>
            <a class="popular-play-author" href="/s/1">LOQO</a>
            <div class="popular-play-composition"><a href="/a/1">OXBRIDGE</a></div>
          </div>`,
          { status: 200 }
        );
      }
      return new Response('', { status: 404 });
    });

    const failedYt: TrackCandidate = {
      cacheKey: 'yt:ykF-c68qTaI',
      provider: 'youtube',
      externalId: 'ykF-c68qTaI',
      artist: 'OXBRIDGE, Maklsh',
      title: 'LOQO',
      duration: 134,
      quality: 'MP3 320k',
      coverUrl: 'https://i.ytimg.com/vi/ykF-c68qTaI/hqdefault.jpg',
      sourceUrl: null,
      streamUrl: null,
    };

    const backups = await rescueSearchForCandidate(
      failedYt,
      ['youtube', 'drivemusic'],
      createMemoryMusicCtx(),
      new Set(['yt:ykF-c68qTaI'])
    );

    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({
      provider: 'drivemusic',
      artist: 'OXBRIDGE',
      title: 'LOQO',
      duration: 134,
      coverUrl: 'https://i.ytimg.com/vi/ykF-c68qTaI/hqdefault.jpg',
    });
  });

  it('computes exact GDStudio custom MD5 hashes and request signatures', () => {
    expect(gdStudioMd5('')).toBe('c4e06cfe8f2923edbb6f2a04b7215560');
    const sig = makeGdStudioSign('ykF-c68qTaI', '1765468000', 'music.gdstudio.xyz', '2026.09.25');
    expect(sig).toBe('1E62ED37');
  });

  it('downloads strict MP3 via GDStudio ytmusic and Odesli->MusicFab Spotify bridge', async () => {
    const validMp3 = new Uint8Array(16_000);
    validMp3.set([0x49, 0x44, 0x33, 0x04, 0x00, 0x00], 0);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === 'https://music.gdstudio.xyz/time') {
        return new Response('1765468000', { status: 200 });
      }
      if (url.startsWith('https://music.gdstudio.xyz/api.php')) {
        return Response.json({ url: 'https://cdn.gdstudio.xyz/krushdance.mp3', br: 320 });
      }
      if (url === 'https://cdn.gdstudio.xyz/krushdance.mp3') {
        return new Response(validMp3, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      }
      if (url.startsWith('https://api.song.link/v1-alpha.1/links')) {
        return Response.json({
          linksByPlatform: {
            spotify: { url: 'https://open.spotify.com/track/krush123' },
          },
        });
      }
      if (url === 'https://musicfab.io/api/spotify') {
        return Response.json({
          data: { metadata: { download: 'https://cdn.musicfab.io/krush123.mp3' } },
        });
      }
      if (url === 'https://cdn.musicfab.io/krush123.mp3') {
        return new Response(validMp3, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
      }
      return new Response('', { status: 404 });
    });

    const gd = await downloadViaGdStudio('krushVid123', '320');
    expect(gd.audio).not.toBeNull();
    expect(gd.audio!.ext).toBe('mp3');
    expect(gd.audio!.quality).toBe('MP3 320k');

    const od = await downloadViaOdesliBridge('krushVid123');
    expect(od.audio).not.toBeNull();
    expect(od.audio!.ext).toBe('mp3');
    expect(od.audio!.mimeType).toBe('audio/mpeg');
  });

  it('aborts hanging converters cleanly when wave timeout hits or a faster backend wins', async () => {
    let hungAborted = false;
    const start = Date.now();
    const timedOut = await raceAbortableWave(
      [
        {
          name: 'hung',
          run: (signal) =>
            new Promise((resolve) => {
              signal.addEventListener('abort', () => {
                hungAborted = true;
                resolve({ audio: null, reason: 'aborted' });
              });
            }),
        },
      ],
      80
    );
    expect(timedOut).toBeNull();
    expect(hungAborted).toBe(true);
    expect(Date.now() - start).toBeLessThan(500);

    let loserAborted = false;
    const validMp3 = new Uint8Array(12_000);
    validMp3.set([0x49, 0x44, 0x33], 0);
    const won = await raceAbortableWave(
      [
        {
          name: 'slow',
          run: (signal) =>
            new Promise((resolve) => {
              signal.addEventListener('abort', () => {
                loserAborted = true;
                resolve({ audio: null });
              });
            }),
        },
        {
          name: 'fast',
          run: async () => ({
            audio: {
              data: validMp3,
              mimeType: 'audio/mpeg',
              ext: 'mp3',
              quality: 'MP3 320k',
              size: validMp3.byteLength,
            },
          }),
        },
      ],
      1000
    );
    expect(won).not.toBeNull();
    expect(won!.ext).toBe('mp3');
    expect(loserAborted).toBe(true);
  });

  it('folds stylized phonk names and rejects wrong-artist/unrelated tracks', () => {
    expect(normalizeQuery('FRØZENF!RE - THE LAST ECLIPSE')).toBe('frozenfire the last eclipse');
    expect(normalizeQuery('A$AP Rocky — Лёд')).toBe('asap rocky лед');

    // Must reject unrelated / wrong-artist results
    expect(
      isRelevantTrackMatch(
        { artist: 'The Anix', title: 'Nothing Lasts Forever' },
        'FRØZENF!RE - THE LAST ECLIPSE'
      )
    ).toBe(false);
    expect(
      isRelevantTrackMatch(
        { artist: 'Lastlings', title: 'Last Breath' },
        'FRØZENF!RE - the last eclipse'
      )
    ).toBe(false);
    expect(
      isRelevantTrackMatch(
        { artist: 'James Horner', title: 'Scorched Earth' },
        'deaf dude - SCORCHED EARTH'
      )
    ).toBe(false);

    // Must accept exact & stylized & reversed matches
    expect(
      isRelevantTrackMatch(
        { artist: 'FRØZENF!RE', title: 'THE LAST ECLIPSE 2' },
        'FRØZENF!RE - THE LAST ECLIPSE'
      )
    ).toBe(true);
    expect(
      isRelevantTrackMatch(
        { artist: 'FROZENFIRE', title: 'The Last Eclipse' },
        'FRØZENF!RE - THE LAST ECLIPSE'
      )
    ).toBe(true);
    expect(
      isRelevantTrackMatch(
        { artist: 'deaf dude', title: 'SCORCHED EARTH' },
        'deaf dude - SCORCHED EARTH'
      )
    ).toBe(true);
    expect(
      isRelevantTrackMatch(
        { artist: 'deaf dude', title: 'SCORCHED EARTH' },
        'SCORCHED EARTH - deaf dude'
      )
    ).toBe(true);
  });
});
