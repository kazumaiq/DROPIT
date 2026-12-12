/**
 * DROPIT Free YouTube-to-MP3 Streaming Relay (Vercel Serverless Function — AWS IPs).
 *
 * Runs outside Cloudflare's IP range so Cloudflare-protected converters (cnv.cx / cnvmp3)
 * return 200 OK instead of HTTP 403, then streams valid MP3 bytes directly to the DROPIT Worker.
 *
 * Usage:
 *   GET /api/ytmp3                         -> health check JSON
 *   GET /api/ytmp3?v=lB2iTlW-S-E&bitrate=320 -> streams audio/mpeg MP3
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isValidMp3Header(chunk) {
  if (!chunk || chunk.byteLength < 4) return false;
  // ID3v2 tag ("ID3")
  if (chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33) return true;
  // MPEG audio frame sync (11 set bits: 0xFF 0xE0..0xFF)
  if (chunk[0] === 0xff && (chunk[1] & 0xe0) === 0xe0 && (chunk[1] & 0x06) !== 0) return true;
  return false;
}

async function fetchTimed(url, init = {}, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveCnvCxStream(videoId, bitrate) {
  const baseHeaders = {
    origin: 'https://frame.y2meta-uk.com',
    referer: 'https://frame.y2meta-uk.com/',
    accept: '*/*',
    'user-agent': UA,
  };

  const keyRes = await fetchTimed(
    `https://cnv.cx/v2/sanity/key?id=${encodeURIComponent(videoId)}`,
    { headers: { ...baseHeaders, 'content-type': 'application/json' } },
    6000
  );
  if (!keyRes.ok) {
    throw new Error(`cnv.cx key HTTP ${keyRes.status}`);
  }
  const keyData = await keyRes.json();
  if (!keyData?.key) {
    throw new Error('cnv.cx missing key');
  }

  const form = new URLSearchParams({
    link: `https://youtu.be/${videoId}`,
    format: 'mp3',
    audioBitrate: bitrate,
    videoQuality: '720',
    filenameStyle: 'pretty',
    vCodec: 'h264',
  }).toString();

  for (let attempt = 0; attempt < 3; attempt++) {
    const convRes = await fetchTimed(
      'https://cnv.cx/v2/converter',
      {
        method: 'POST',
        headers: {
          ...baseHeaders,
          'content-type': 'application/x-www-form-urlencoded',
          key: keyData.key,
        },
        body: form,
      },
      10000
    );
    if (!convRes.ok) {
      throw new Error(`cnv.cx conv HTTP ${convRes.status}`);
    }
    const conv = await convRes.json();

    if (
      (conv?.status === 'tunnel' || conv?.status === 'stream' || conv?.status === 'redirect') &&
      conv?.url
    ) {
      const dlUrl = conv.url.replace('/tunnel?', '/tunnel/?');
      const audioRes = await fetchTimed(
        dlUrl,
        {
          redirect: 'follow',
          headers: {
            'user-agent': UA,
            referer: 'https://frame.y2meta-uk.com/',
            accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.5',
          },
        },
        15000
      );
      if (!audioRes.ok || !audioRes.body) {
        throw new Error(`cnv.cx dl HTTP ${audioRes.status}`);
      }
      return { res: audioRes, quality: `MP3 ${bitrate}k` };
    }

    if (conv?.status === 'processing' || conv?.status === 'running' || conv?.text === 'processing') {
      await sleep(1000);
      continue;
    }

    throw new Error(`cnv.cx ${conv?.status || conv?.text || 'rejected'}`);
  }

  throw new Error('cnv.cx processing timeout');
}

async function resolveCnvMp3Stream(videoId, bitrate) {
  const qualityCode = bitrate === '128' ? 4 : 0;
  const headers = {
    'user-agent': UA,
    'content-type': 'application/json',
    origin: 'https://cnvmp3.com',
    referer: 'https://cnvmp3.com/v55',
  };

  const convRes = await fetchTimed(
    'https://cnvmp3.com/download_video_ucep.php',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url: `https://www.youtube.com/watch?v=${videoId}`,
        quality: qualityCode,
        title: videoId,
        formatValue: 1,
      }),
    },
    10000
  );
  if (!convRes.ok) throw new Error(`cnvmp3 HTTP ${convRes.status}`);
  const conv = await convRes.json();
  if (!conv?.success || !conv?.download_link) throw new Error('cnvmp3 no link');

  const audioRes = await fetchTimed(
    conv.download_link,
    {
      redirect: 'follow',
      headers: {
        'user-agent': UA,
        referer: 'https://cnvmp3.com/',
      },
    },
    12000
  );
  if (!audioRes.ok || !audioRes.body) throw new Error(`cnvmp3 dl HTTP ${audioRes.status}`);
  return { res: audioRes, quality: `MP3 ${bitrate}k` };
}

/**
 * Peeks the first chunk to confirm valid MP3 bytes, then streams the rest without buffering the whole file.
 */
async function buildVerifiedMp3Response(upstreamRes, quality) {
  const reader = upstreamRes.body.getReader();
  const first = await reader.read();
  if (first.done || !first.value || !isValidMp3Header(first.value)) {
    reader.cancel().catch(() => {});
    throw new Error('upstream returned non-MP3 bytes');
  }

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(first.value);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
      } else {
        controller.enqueue(value);
      }
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });

  const headers = new Headers({
    'content-type': 'audio/mpeg',
    'x-audio-quality': quality,
    'cache-control': 'no-store',
  });
  const len = upstreamRes.headers.get('content-length');
  if (len) headers.set('content-length', len);

  return new Response(stream, { status: 200, headers });
}

export async function GET(request) {
  const url = new URL(request.url);
  const videoId = (url.searchParams.get('v') || url.searchParams.get('id') || '').trim();
  const rawBitrate = (url.searchParams.get('bitrate') || '320').trim();
  const bitrate = rawBitrate === '128' || rawBitrate === '256' || rawBitrate === '320' ? rawBitrate : '320';

  if (!videoId) {
    return Response.json({
      ok: true,
      service: 'dropit-ytmp3-relay',
      usage: '/api/ytmp3?v=<11-char-youtube-id>&bitrate=320',
    });
  }

  if (!VIDEO_ID_RE.test(videoId)) {
    return Response.json({ ok: false, error: 'Invalid YouTube video ID' }, { status: 400 });
  }

  const errors = [];

  // 1. Try cnv.cx at requested bitrate (e.g. 320k), then fallback to 128k if needed
  const bitrates = bitrate === '128' ? ['128'] : [bitrate, '128'];
  for (const br of bitrates) {
    try {
      const { res, quality } = await resolveCnvCxStream(videoId, br);
      return await buildVerifiedMp3Response(res, quality);
    } catch (err) {
      errors.push(`cnv.cx(${br}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 2. Fallback to cnvmp3.com
  try {
    const { res, quality } = await resolveCnvMp3Stream(videoId, bitrate);
    return await buildVerifiedMp3Response(res, quality);
  } catch (err) {
    errors.push(`cnvmp3: ${err instanceof Error ? err.message : String(err)}`);
  }

  return Response.json({ ok: false, error: errors.join(' | ') }, { status: 502 });
}
