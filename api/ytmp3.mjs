/**
 * DROPIT Free YouTube-to-MP3 Streaming Relay (Vercel Serverless Function — AWS IPs).
 *
 * Races 3 live verified backends in parallel from Vercel's AWS IP:
 *   1. YT2Song  (direct 320kbps MP3 stream)
 *   2. SaveTube (AES-128-CBC CDN API -> MP3 stream)
 *   3. SaveNow  (y2down / p.savenow.to -> MP3 stream)
 *
 * First backend to return verified MP3 bytes wins immediately and aborts the others.
 *
 * Usage:
 *   GET /api/ytmp3                            -> health check JSON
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

const SAVETUBE_KEY_HEX = 'C5D58EF67A7584E4A29F6C35BBC4EB12';
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

function sleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isValidMp3Header(chunk) {
  if (!chunk || chunk.byteLength < 4) return false;
  // ID3v2 ("ID3")
  if (chunk[0] === 0x49 && chunk[1] === 0x44 && chunk[2] === 0x33) return true;
  // MPEG audio frame sync (0xFF 0xE0..0xFF)
  if (chunk[0] === 0xff && (chunk[1] & 0xe0) === 0xe0 && (chunk[1] & 0x06) !== 0) return true;
  return false;
}

async function fetchTimed(url, init = {}, timeoutMs = 12000, parentSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  if (parentSignal) {
    if (parentSignal.aborted) ctrl.abort();
    else parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
  }
}

async function decryptSaveTube(encryptedBase64) {
  const raw = Uint8Array.from(Buffer.from(encryptedBase64.replace(/\s+/g, ''), 'base64'));
  if (raw.byteLength <= 16) return null;
  const iv = raw.slice(0, 16);
  const ciphertext = raw.slice(16);
  const keyBytes = Uint8Array.from(Buffer.from(SAVETUBE_KEY_HEX, 'hex'));
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, ciphertext);
  return JSON.parse(new TextDecoder().decode(plain));
}

/**
 * Peeks the first chunk to confirm valid MP3 bytes, then returns a streaming Response.
 */
async function verifyAndWrapMp3Stream(upstreamRes, quality, backendName) {
  if (!upstreamRes.ok || !upstreamRes.body) {
    throw new Error(`dl HTTP ${upstreamRes.status}`);
  }
  const ct = (upstreamRes.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json')) {
    throw new Error(`bad ct ${ct}`);
  }

  const reader = upstreamRes.body.getReader();
  const first = await reader.read();
  if (first.done || !first.value || !isValidMp3Header(first.value)) {
    reader.cancel().catch(() => {});
    throw new Error('non-MP3 header');
  }

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(first.value);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });

  const headers = new Headers({
    'content-type': 'audio/mpeg',
    'x-audio-quality': quality,
    'x-relay-backend': backendName,
    'cache-control': 'no-store',
  });
  const len = upstreamRes.headers.get('content-length');
  if (len) headers.set('content-length', len);
  return new Response(stream, { status: 200, headers });
}

/** 1. YT2Song — streams 320kbps MP3 directly from POST /api/v1/download */
async function fetchViaYt2Song(videoId, bitrate, signal) {
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const headers = {
    ...CHROME_HINTS,
    accept: 'application/json',
    'content-type': 'application/json',
    origin: 'https://yt2song.com',
    referer: 'https://yt2song.com/',
  };

  const infoRes = await fetchTimed(
    'https://yt2song.com/api/v1/infos',
    { method: 'POST', headers, body: JSON.stringify({ url: ytUrl }) },
    7000,
    signal
  );
  if (!infoRes.ok) throw new Error(`info HTTP ${infoRes.status}`);
  const info = await infoRes.json();
  const dur = Math.max(1, Number.parseInt(String(info.duration || 180), 10) - 1);

  const dlRes = await fetchTimed(
    'https://yt2song.com/api/v1/download',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url: ytUrl,
        name: info.title || videoId,
        startTime: 0,
        endTime: dur,
        bitrate,
        format: 'mp3',
        artist: info.artist || '',
        album: info.album || '',
        year: info.year || '',
        description: '',
        thumbnail: info.thumbnail || '',
      }),
    },
    18000,
    signal
  );

  return verifyAndWrapMp3Stream(dlRes, `MP3 ${bitrate}k`, 'yt2song');
}

/** 2. SaveTube — AES-128-CBC CDN API -> direct MP3 stream */
async function fetchViaSaveTube(videoId, signal) {
  const cdnRes = await fetchTimed('https://media.savetube.vip/api/random-cdn', { headers: CHROME_HINTS }, 4000, signal);
  if (!cdnRes.ok) throw new Error(`cdn HTTP ${cdnRes.status}`);
  const { cdn } = await cdnRes.json();
  if (!cdn) throw new Error('no cdn');

  const apiHeaders = {
    ...CHROME_HINTS,
    'content-type': 'application/json',
    origin: 'https://y2mate.net.co',
    referer: 'https://y2mate.net.co/',
  };

  const infoRes = await fetchTimed(
    `https://${cdn}/v2/info`,
    {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}` }),
    },
    7000,
    signal
  );
  if (!infoRes.ok) throw new Error(`info HTTP ${infoRes.status}`);
  const infoJson = await infoRes.json();
  if (!infoJson?.status || typeof infoJson.data !== 'string') {
    throw new Error(infoJson?.message || 'info failed');
  }

  const decrypted = await decryptSaveTube(infoJson.data);
  if (!decrypted?.key) throw new Error('decrypt failed');

  const formats = Array.isArray(decrypted.audio_formats) ? decrypted.audio_formats : [];
  const quality = String(formats[0]?.quality || formats[0]?.abr || '128');

  const dlApiRes = await fetchTimed(
    `https://${cdn}/download`,
    {
      method: 'POST',
      headers: apiHeaders,
      body: JSON.stringify({ id: videoId, downloadType: 'audio', quality, key: decrypted.key }),
    },
    10000,
    signal
  );
  if (!dlApiRes.ok) throw new Error(`dlApi HTTP ${dlApiRes.status}`);
  const dlJson = await dlApiRes.json();
  const dlUrl = dlJson?.data?.downloadUrl;
  if (!dlJson?.status || !dlUrl) throw new Error('no downloadUrl');

  const audioRes = await fetchTimed(
    dlUrl,
    { redirect: 'follow', headers: { 'user-agent': UA, referer: 'https://y2mate.net.co/' } },
    15000,
    signal
  );
  return verifyAndWrapMp3Stream(audioRes, `MP3 ${quality}k`, 'savetube');
}

/** 3. SaveNow (p.savenow.to / y2down) -> direct MP3 stream */
async function fetchViaSaveNow(videoId, signal) {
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
  const initRes = await fetchTimed(startUrl, { headers }, 8000, signal);
  if (!initRes.ok) throw new Error(`init HTTP ${initRes.status}`);
  const init = await initRes.json();
  if (!init?.progress_url) throw new Error('no progress_url');

  for (let i = 0; i < 12; i++) {
    if (signal.aborted) throw new Error('aborted');
    await sleep(1000, signal);
    const pr = await fetchTimed(init.progress_url, { headers }, 5000, signal);
    if (!pr.ok) continue;
    const pd = await pr.json();
    if (pd?.download_url) {
      const audioRes = await fetchTimed(
        pd.download_url,
        { redirect: 'follow', headers: { 'user-agent': UA } },
        15000,
        signal
      );
      return verifyAndWrapMp3Stream(audioRes, 'MP3 192k', 'savenow');
    }
  }
  throw new Error('poll timeout');
}

/**
 * Races all 3 live backends simultaneously; the first to deliver valid MP3 bytes wins
 * and aborts the remaining in-flight tasks.
 */
async function raceMp3Backends(videoId, bitrate) {
  const ctrl = new AbortController();
  const hardTimer = setTimeout(() => ctrl.abort(), 24_000);

  const tasks = [
    { name: 'yt2song', run: (s) => fetchViaYt2Song(videoId, bitrate, s) },
    { name: 'savetube', run: (s) => fetchViaSaveTube(videoId, s) },
    { name: 'savenow', run: (s) => fetchViaSaveNow(videoId, s) },
  ];

  const errors = [];

  try {
    return await new Promise((resolve, reject) => {
      let remaining = tasks.length;
      let settled = false;

      for (const task of tasks) {
        task
          .run(ctrl.signal)
          .then((response) => {
            if (settled) return;
            settled = true;
            // NOTE: Do NOT abort ctrl here because the winning Response body stream may still be reading!
            resolve(response);
          })
          .catch((err) => {
            errors.push(`${task.name}: ${err instanceof Error ? err.message : String(err)}`);
            remaining--;
            if (remaining <= 0 && !settled) {
              settled = true;
              reject(new Error(errors.join(' | ')));
            }
          });
      }
    });
  } finally {
    clearTimeout(hardTimer);
  }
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
      backends: ['yt2song', 'savetube', 'savenow'],
      usage: '/api/ytmp3?v=<11-char-youtube-id>&bitrate=320',
    });
  }

  if (!VIDEO_ID_RE.test(videoId)) {
    return Response.json({ ok: false, error: 'Invalid YouTube video ID' }, { status: 400 });
  }

  try {
    return await raceMp3Backends(videoId, bitrate);
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }
}
