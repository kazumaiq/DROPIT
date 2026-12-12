/**
 * DROPIT Free YouTube-to-MP3 Streaming Relay (Vercel Serverless Function — AWS IPs).
 *
 * Usage:
 *   GET /api/ytmp3                            -> health check JSON
 *   GET /api/ytmp3?diag=1&v=lB2iTlW-S-E       -> probe all backends from Vercel's live IP
 *   GET /api/ytmp3?v=lB2iTlW-S-E&bitrate=320  -> streams audio/mpeg MP3
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

const CHROME_HINTS = {
  'user-agent': UA,
  'accept-language': 'en-US,en;q=0.9',
  'sec-ch-ua': '"Google Chrome";v="135", "Not-A.Brand";v="8", "Chromium";v="135"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'cross-site',
};

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isValidMp3Header(chunk) {
  if (!chunk || chunk.byteLength < 4) return false;
  if (chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33) return true;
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
    ...CHROME_HINTS,
    origin: 'https://frame.y2meta-uk.com',
    referer: 'https://frame.y2meta-uk.com/',
    accept: '*/*',
  };

  const keyRes = await fetchTimed(
    `https://cnv.cx/v2/sanity/key?id=${encodeURIComponent(videoId)}`,
    { headers: { ...baseHeaders, 'content-type': 'application/json' } },
    6000
  );
  if (!keyRes.ok) throw new Error(`key HTTP ${keyRes.status}`);
  const keyData = await keyRes.json();
  if (!keyData?.key) throw new Error('missing key');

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
    if (!convRes.ok) throw new Error(`conv HTTP ${convRes.status}`);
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
      if (!audioRes.ok || !audioRes.body) throw new Error(`dl HTTP ${audioRes.status}`);
      return { res: audioRes, quality: `MP3 ${bitrate}k` };
    }

    if (conv?.status === 'processing' || conv?.status === 'running' || conv?.text === 'processing') {
      await sleep(1000);
      continue;
    }

    throw new Error(`${conv?.status || conv?.text || 'rejected'}`);
  }

  throw new Error('processing timeout');
}

async function resolveSaveNowStream(videoId) {
  const headers = {
    ...CHROME_HINTS,
    accept: '*/*',
    origin: 'https://y2down.cc',
    referer: 'https://y2down.cc/',
  };
  const startUrl =
    'https://p.savenow.to/ajax/download.php?' +
    new URLSearchParams({
      copyright: '0',
      format: 'mp3',
      url: `https://www.youtube.com/watch?v=${videoId}`,
      api: 'dfcb6d76f2f6a9894gjkege8a4ab232222',
    });
  const initRes = await fetchTimed(startUrl, { headers }, 6000);
  if (!initRes.ok) throw new Error(`init HTTP ${initRes.status}`);
  const init = await initRes.json();
  if (!init?.progress_url) throw new Error('no progress_url');

  for (let i = 0; i < 8; i++) {
    await sleep(1200);
    const pr = await fetchTimed(init.progress_url, { headers }, 5000);
    if (!pr.ok) continue;
    const pd = await pr.json();
    if (pd?.download_url) {
      const audioRes = await fetchTimed(
        pd.download_url,
        { redirect: 'follow', headers: { 'user-agent': UA } },
        14000
      );
      if (!audioRes.ok || !audioRes.body) throw new Error(`dl HTTP ${audioRes.status}`);
      return { res: audioRes, quality: 'MP3 192k' };
    }
  }
  throw new Error('poll timeout');
}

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
      if (done) controller.close();
      else controller.enqueue(value);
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

async function runDiagnostics(videoId) {
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const probe = async (name, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      return { name, ms: Date.now() - t0, detail };
    } catch (e) {
      return { name, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) };
    }
  };

  return Promise.all([
    probe('cnv.cx', async () => {
      const r = await fetchTimed(
        `https://cnv.cx/v2/sanity/key?id=${videoId}`,
        { headers: { ...CHROME_HINTS, origin: 'https://frame.y2meta-uk.com', referer: 'https://frame.y2meta-uk.com/' } },
        5000
      );
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
    probe('savenow', async () => {
      const r = await fetchTimed(
        `https://p.savenow.to/ajax/download.php?copyright=0&format=mp3&url=${encodeURIComponent(ytUrl)}&api=dfcb6d76f2f6a9894gjkege8a4ab232222`,
        { headers: { ...CHROME_HINTS, origin: 'https://y2down.cc', referer: 'https://y2down.cc/' } },
        5000
      );
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
    probe('convert1s', async () => {
      const r = await fetchTimed(
        'https://hub.convert1s.com/api/download',
        {
          method: 'POST',
          headers: { ...CHROME_HINTS, origin: 'https://media.ytmp3.gg', referer: 'https://media.ytmp3.gg/', 'content-type': 'application/json' },
          body: JSON.stringify({ url: ytUrl, os: 'macos', output: { type: 'audio', format: 'mp3', quality: '' }, audio: { bitrate: '128k' } }),
        },
        5000
      );
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
    probe('ytmp3.gl', async () => {
      const k = 'ytmp3_6ef65ed9e4361dc8865b690eea2ca4623b7fdaa9759db3b904e8fc6d0b62e31a';
      const r = await fetchTimed(
        `https://fancy-sea-5d3d.holy-breeze-fec5.workers.dev/?m=i&k=${k}&v=${videoId}&f=mp3&_=${Date.now()}`,
        { headers: { ...CHROME_HINTS, origin: 'https://ytmp3.gl', referer: 'https://ytmp3.gl/' } },
        5000
      );
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
    probe('savetube', async () => {
      const c = await fetchTimed('https://media.savetube.vip/api/random-cdn', { headers: CHROME_HINTS }, 4000);
      const cj = await c.json().catch(() => ({}));
      if (!cj?.cdn) return `cdn HTTP ${c.status}`;
      const r = await fetchTimed(
        `https://${cj.cdn}/v2/info`,
        {
          method: 'POST',
          headers: { ...CHROME_HINTS, 'content-type': 'application/json', origin: 'https://y2mate.net.co', referer: 'https://y2mate.net.co/' },
          body: JSON.stringify({ url: ytUrl }),
        },
        5000
      );
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
    probe('yt2song', async () => {
      const r = await fetchTimed(
        'https://yt2song.com/api/v1/infos',
        {
          method: 'POST',
          headers: { ...CHROME_HINTS, 'content-type': 'application/json', origin: 'https://yt2song.com', referer: 'https://yt2song.com/' },
          body: JSON.stringify({ url: ytUrl }),
        },
        5000
      );
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
    probe('innertube-vr', async () => {
      const r = await fetchTimed(
        'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'user-agent': UA },
          body: JSON.stringify({
            videoId,
            context: { client: { clientName: 'ANDROID_VR', clientVersion: '1.60.19', deviceMake: 'Oculus', deviceModel: 'Quest 3', osName: 'Android', osVersion: '12L', hl: 'en', gl: 'US' } },
          }),
        },
        5000
      );
      const j = await r.json().catch(() => ({}));
      return `HTTP ${r.status} status=${j?.playabilityStatus?.status} reason=${j?.playabilityStatus?.reason || ''}`;
    }),
    probe('piped-private', async () => {
      const r = await fetchTimed(`https://api.piped.private.coffee/streams/${videoId}`, { headers: CHROME_HINTS }, 5000);
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
    probe('invidious-nadeko', async () => {
      const r = await fetchTimed(`https://inv.nadeko.net/api/v1/videos/${videoId}?fields=adaptiveFormats`, { headers: CHROME_HINTS }, 5000);
      return `HTTP ${r.status} ${(await r.text()).slice(0, 80)}`;
    }),
  ]);
}

export async function GET(request) {
  const url = new URL(request.url);
  const videoId = (url.searchParams.get('v') || url.searchParams.get('id') || '').trim();
  const rawBitrate = (url.searchParams.get('bitrate') || '320').trim();
  const bitrate = rawBitrate === '128' || rawBitrate === '256' || rawBitrate === '320' ? rawBitrate : '320';

  if (url.searchParams.get('diag') === '1') {
    const vid = VIDEO_ID_RE.test(videoId) ? videoId : 'lB2iTlW-S-E';
    const results = await runDiagnostics(vid);
    return Response.json({ ok: true, videoId: vid, results });
  }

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

  for (const br of bitrate === '128' ? ['128'] : [bitrate, '128']) {
    try {
      const { res, quality } = await resolveCnvCxStream(videoId, br);
      return await buildVerifiedMp3Response(res, quality);
    } catch (err) {
      errors.push(`cnv.cx(${br}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  try {
    const { res, quality } = await resolveSaveNowStream(videoId);
    return await buildVerifiedMp3Response(res, quality);
  } catch (err) {
    errors.push(`savenow: ${err instanceof Error ? err.message : String(err)}`);
  }

  return Response.json({ ok: false, error: errors.join(' | ') }, { status: 502 });
}
