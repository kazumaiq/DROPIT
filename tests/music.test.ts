import { afterEach, describe, expect, it, vi } from 'vitest';
import { deduplicateTracks, scoreTrackCandidate } from '../src/music/engine';
import { parseDurationString, parseHitmotopHtml } from '../src/music/providers/hitmotop';
import { downloadHlsMp3 } from '../src/music/providers/soundcloud';
import { splitArtistAndTitle, type TrackCandidate } from '../src/music/types';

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

  it('ranks exact full tracks above previews and unwanted remixes, while keeping distinct versions on dedup', () => {
    const fullOriginal: TrackCandidate = {
      cacheKey: 'sc:1',
      provider: 'soundcloud',
      externalId: '1',
      artist: 'Kordhell',
      title: 'Murder In My Mind',
      duration: 145,
      quality: 'MP3',
      coverUrl: null,
      sourceUrl: null,
      streamUrl: null,
      isPreview: false,
    };
    const previewTrack: TrackCandidate = {
      ...fullOriginal,
      cacheKey: 'sc:2',
      externalId: '2',
      duration: 30,
      isPreview: true,
    };
    const slowedVersion: TrackCandidate = {
      ...fullOriginal,
      cacheKey: 'hm:3',
      provider: 'hitmotop',
      externalId: '3',
      title: 'Murder In My Mind (Slowed)',
    };
    const duplicateOriginal: TrackCandidate = {
      ...fullOriginal,
      cacheKey: 'au:4',
      provider: 'audius',
      externalId: '4',
    };

    const order: Array<'soundcloud' | 'hitmotop' | 'audius'> = ['soundcloud', 'hitmotop', 'audius'];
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
    expect(deduped.map((t) => t.cacheKey)).toEqual(['sc:1', 'hm:3']);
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
