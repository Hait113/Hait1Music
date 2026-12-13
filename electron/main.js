const { app, BrowserWindow, ipcMain, Tray, Menu, globalShortcut, nativeImage } = require('electron');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { Readable } = require('stream');
const { spawn } = require('child_process');
const { DiscordRPCClient } = require('./discord-rpc');

let ffmpegPath = null;
try {
  const rawFfmpeg = require('ffmpeg-static');
  ffmpegPath = rawFfmpeg ? rawFfmpeg.replace('app.asar', 'app.asar.unpacked') : null;
} catch (_) {}

let mainWindow = null;
let tray = null;
let proxyServer = null;
let proxyPort = 17413;
let isQuitting = false;
const discordRpc = new DiscordRPCClient();

const WWW_DIR = path.join(__dirname, '..', 'www');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp'
};

function serveStaticFile(reqPath, res) {
  let cleanPath = decodeURIComponent(reqPath.split('?')[0]);
  if (cleanPath === '/' || cleanPath === '') cleanPath = '/index.html';
  const filePath = path.normalize(path.join(WWW_DIR, cleanPath));

  // Prevent path traversal outside WWW_DIR
  if (!filePath.startsWith(WWW_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
}

const CHUNK_SIZE = 262144; // 256 KB (fast & bypasses YouTube 403 / throttling)
const MAX_TRANSCODE_CACHE_ITEMS = 6;
const MAX_TRANSCODE_SOURCE_BYTES = 25 * 1024 * 1024; // 25 MB (~25 min AAC)
const transcodeCache = new Map(); // targetUrl -> { promise }

function waitForDrain(writable) {
  return new Promise((resolve) => {
    if (!writable || writable.destroyed || writable.writableEnded) return resolve(false);
    const done = (ok) => {
      writable.off('drain', onDrain);
      writable.off('close', onClose);
      writable.off('error', onClose);
      resolve(ok);
    };
    const onDrain = () => done(true);
    const onClose = () => done(false);
    writable.once('drain', onDrain);
    writable.once('close', onClose);
    writable.once('error', onClose);
  });
}

function parseRangeHeader(rangeHeader, totalLen) {
  if (!rangeHeader) return null;
  if (!totalLen || totalLen <= 0) return { invalid: true };
  const m = String(rangeHeader).trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!m || (!m[1] && !m[2])) return { invalid: true };

  let start;
  let end;
  if (!m[1]) {
    // Suffix range: bytes=-500
    const suffix = Number(m[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, totalLen - suffix);
    end = totalLen - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), totalLen - 1) : (totalLen - 1);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalLen || start > end) {
    return { invalid: true };
  }
  return { start, end };
}

function extractClenFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const clen = Number(u.searchParams.get('clen'));
    return Number.isFinite(clen) && clen > 0 ? clen : 0;
  } catch (_) {
    return 0;
  }
}

function extractMimeFromUrl(rawUrl, fallback = 'audio/webm') {
  try {
    const u = new URL(rawUrl);
    return u.searchParams.get('mime') || fallback;
  } catch (_) {
    return fallback;
  }
}

async function fetchGoogleVideoChunk(targetUrl, ua, start, end, signal) {
  let lastStatus = 502;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted) return { ok: false, status: 499, buf: Buffer.alloc(0) };
    try {
      const useHeaderFallback = attempt === 2;
      let fetchUrl = targetUrl;
      const headers = { 'User-Agent': ua };
      if (useHeaderFallback) {
        headers['Range'] = `bytes=${start}-${end}`;
      } else {
        const u = new URL(targetUrl);
        u.searchParams.set('range', `${start}-${end}`);
        fetchUrl = u.toString();
      }
      const r = await fetch(fetchUrl, { headers, redirect: 'follow', signal });
      lastStatus = r.status;
      if (r.ok || r.status === 206) {
        const buf = Buffer.from(await r.arrayBuffer());
        return {
          ok: true,
          status: r.status,
          buf,
          contentType: r.headers.get('content-type') || '',
          contentRange: r.headers.get('content-range') || ''
        };
      }
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        return { ok: false, status: 499, buf: Buffer.alloc(0) };
      }
    }
    if (attempt < 2) {
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
  return { ok: false, status: lastStatus, buf: Buffer.alloc(0) };
}

async function probeTotalLength(targetUrl, ua, signal) {
  const fromUrl = extractClenFromUrl(targetUrl);
  if (fromUrl > 0) return { totalLen: fromUrl, firstChunk: null };
  const r = await fetch(targetUrl, {
    headers: { 'User-Agent': ua, 'Range': `bytes=0-${CHUNK_SIZE - 1}` },
    redirect: 'follow',
    signal
  });
  if (!r.ok && r.status !== 206) {
    return { totalLen: 0, status: r.status, firstChunk: null };
  }
  const cr = r.headers.get('content-range') || '';
  const m = cr.match(/\/(\d+)$/);
  const buf = Buffer.from(await r.arrayBuffer());
  const totalLen = m ? Number(m[1]) : Number(r.headers.get('content-length') || buf.length);
  return {
    totalLen,
    firstChunk: {
      ok: true,
      status: r.status,
      buf,
      contentType: r.headers.get('content-type') || ''
    }
  };
}

async function transcodeToMp3Buffer(targetUrl, ua, totalLen) {
  const ranges = [];
  for (let pos = 0; pos < totalLen; pos += CHUNK_SIZE) {
    ranges.push([pos, Math.min(pos + CHUNK_SIZE - 1, totalLen - 1)]);
  }

  const ff = spawn(ffmpegPath, [
    '-i', 'pipe:0',
    '-vn',
    '-c:a', 'libmp3lame',
    '-b:a', '192k',
    '-compression_level', '7',
    '-f', 'mp3',
    'pipe:1'
  ], { stdio: ['pipe', 'pipe', 'ignore'] });

  const mp3Chunks = [];
  ff.stdout.on('data', (chunk) => mp3Chunks.push(chunk));
  ff.stdin.on('error', () => {});

  const ffDone = new Promise((resolve, reject) => {
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('ffmpeg exited with code ' + code));
    });
  });

  // Download chunks with 4 parallel workers and pipe into ffmpeg in strict order
  const downloaded = new Map();
  let nextDownloadIdx = 0;
  let nextWriteIdx = 0;
  let failedErr = null;
  let notifyWriter = null;

  const wakeWriter = () => {
    if (notifyWriter) {
      const fn = notifyWriter;
      notifyWriter = null;
      fn();
    }
  };

  async function downloadWorker() {
    while (!failedErr) {
      const idx = nextDownloadIdx++;
      if (idx >= ranges.length) return;
      const [start, end] = ranges[idx];
      const chunk = await fetchGoogleVideoChunk(targetUrl, ua, start, end);
      if (!chunk.ok || !chunk.buf.length) {
        failedErr = new Error('Upstream chunk error ' + chunk.status);
        wakeWriter();
        return;
      }
      downloaded.set(idx, chunk.buf);
      wakeWriter();
    }
  }

  const writerPromise = (async () => {
    while (nextWriteIdx < ranges.length) {
      if (failedErr) break;
      if (!downloaded.has(nextWriteIdx)) {
        await new Promise((resolve) => { notifyWriter = resolve; });
        continue;
      }
      const buf = downloaded.get(nextWriteIdx);
      downloaded.delete(nextWriteIdx);
      nextWriteIdx++;
      if (ff.stdin.destroyed) break;
      const ok = ff.stdin.write(buf);
      if (!ok) {
        const drained = await waitForDrain(ff.stdin);
        if (!drained) break;
      }
    }
    try { ff.stdin.end(); } catch (_) {}
  })();

  const workers = Array.from({ length: Math.min(4, ranges.length) }, () => downloadWorker());
  await Promise.all([...workers, writerPromise]);

  if (failedErr) {
    try { ff.kill('SIGKILL'); } catch (_) {}
    throw failedErr;
  }

  await ffDone;
  const out = Buffer.concat(mp3Chunks);
  if (!out.length) throw new Error('Empty ffmpeg output');
  return out;
}

function getOrStartTranscode(targetUrl, ua, totalLen) {
  if (transcodeCache.has(targetUrl)) {
    const existing = transcodeCache.get(targetUrl);
    // Refresh LRU order
    transcodeCache.delete(targetUrl);
    transcodeCache.set(targetUrl, existing);
    return existing.promise;
  }
  const promise = transcodeToMp3Buffer(targetUrl, ua, totalLen).catch((err) => {
    transcodeCache.delete(targetUrl);
    throw err;
  });
  transcodeCache.set(targetUrl, { promise });
  while (transcodeCache.size > MAX_TRANSCODE_CACHE_ITEMS) {
    const oldestKey = transcodeCache.keys().next().value;
    transcodeCache.delete(oldestKey);
  }
  return promise;
}

async function transcodeHlsToMp3Buffer(m3u8Url, ua) {
  const m3u8Res = await fetch(m3u8Url, { headers: { 'User-Agent': ua }, redirect: 'follow' });
  if (!m3u8Res.ok) throw new Error('HLS playlist HTTP ' + m3u8Res.status);
  const m3u8Text = await m3u8Res.text();

  const segUrls = [];
  for (const rawLine of m3u8Text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const mapMatch = line.match(/^#EXT-X-MAP:URI="([^"]+)"/i);
    if (mapMatch) {
      segUrls.push(new URL(mapMatch[1], m3u8Url).toString());
    } else if (!line.startsWith('#')) {
      segUrls.push(new URL(line, m3u8Url).toString());
    }
  }
  if (!segUrls.length) throw new Error('Empty HLS playlist');

  const ff = spawn(ffmpegPath, [
    '-i', 'pipe:0',
    '-vn',
    '-c:a', 'libmp3lame',
    '-b:a', '192k',
    '-compression_level', '7',
    '-f', 'mp3',
    'pipe:1'
  ], { stdio: ['pipe', 'pipe', 'ignore'] });

  const mp3Chunks = [];
  ff.stdout.on('data', (chunk) => mp3Chunks.push(chunk));
  ff.stdin.on('error', () => {});

  const ffDone = new Promise((resolve, reject) => {
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('ffmpeg HLS exited with code ' + code));
    });
  });

  // Download HLS segments in 6 parallel workers & pipe into ffmpeg in strict order
  const downloaded = new Map();
  let nextDownloadIdx = 0;
  let nextWriteIdx = 0;
  let failedErr = null;
  let notifyWriter = null;

  const wakeWriter = () => {
    if (notifyWriter) {
      const fn = notifyWriter;
      notifyWriter = null;
      fn();
    }
  };

  async function segWorker() {
    while (!failedErr) {
      const idx = nextDownloadIdx++;
      if (idx >= segUrls.length) return;
      let okBuf = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetch(segUrls[idx], { headers: { 'User-Agent': ua }, redirect: 'follow' });
          if (r.ok) {
            okBuf = Buffer.from(await r.arrayBuffer());
            break;
          }
        } catch (_) {}
      }
      if (!okBuf || !okBuf.length) {
        failedErr = new Error('HLS segment failed at index ' + idx);
        wakeWriter();
        return;
      }
      downloaded.set(idx, okBuf);
      wakeWriter();
    }
  }

  const writerPromise = (async () => {
    while (nextWriteIdx < segUrls.length) {
      if (failedErr) break;
      if (!downloaded.has(nextWriteIdx)) {
        await new Promise((resolve) => { notifyWriter = resolve; });
        continue;
      }
      const buf = downloaded.get(nextWriteIdx);
      downloaded.delete(nextWriteIdx);
      nextWriteIdx++;
      if (ff.stdin.destroyed) break;
      const ok = ff.stdin.write(buf);
      if (!ok) {
        const drained = await waitForDrain(ff.stdin);
        if (!drained) break;
      }
    }
    try { ff.stdin.end(); } catch (_) {}
  })();

  const workers = Array.from({ length: Math.min(6, segUrls.length) }, () => segWorker());
  await Promise.all([...workers, writerPromise]);

  if (failedErr) {
    try { ff.kill('SIGKILL'); } catch (_) {}
    throw failedErr;
  }

  await ffDone;
  const out = Buffer.concat(mp3Chunks);
  if (!out.length) throw new Error('Empty ffmpeg HLS output');
  return out;
}

function getOrStartHlsTranscode(m3u8Url, ua) {
  const key = 'hls:' + m3u8Url;
  if (transcodeCache.has(key)) {
    const existing = transcodeCache.get(key);
    transcodeCache.delete(key);
    transcodeCache.set(key, existing);
    return existing.promise;
  }
  const promise = transcodeHlsToMp3Buffer(m3u8Url, ua).catch((err) => {
    transcodeCache.delete(key);
    throw err;
  });
  transcodeCache.set(key, { promise });
  while (transcodeCache.size > MAX_TRANSCODE_CACHE_ITEMS) {
    const oldestKey = transcodeCache.keys().next().value;
    transcodeCache.delete(oldestKey);
  }
  return promise;
}

function serveBufferWithRange(req, res, buf, contentType) {
  const totalLen = buf.length;
  const baseHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'no-cache'
  };

  if (req.headers.range) {
    const range = parseRangeHeader(req.headers.range, totalLen);
    if (!range || range.invalid) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${totalLen}` });
      return res.end();
    }
    const sliceLen = range.end - range.start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${range.start}-${range.end}/${totalLen}`,
      'Content-Length': String(sliceLen)
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(buf.subarray(range.start, range.end + 1));
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': String(totalLen) });
  if (req.method === 'HEAD') return res.end();
  return res.end(buf);
}

function startLocalServer(port = 17413) {
  return new Promise((resolve) => {
    proxyServer = http.createServer(async (req, res) => {
      try {
        const parsed = new URL(req.url, `http://127.0.0.1:${proxyPort}`);

        // Audio stream proxy (chunked 256KB Range streaming for YouTube googlevideo + cached seekable AAC->MP3 transcode)
        if (parsed.pathname === '/stream') {
          if (req.method === 'OPTIONS') {
            res.writeHead(204, {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
              'Access-Control-Allow-Headers': 'Range',
              'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type'
            });
            return res.end();
          }

          const targetUrl = parsed.searchParams.get('url');
          const ua = parsed.searchParams.get('ua') || 'Mozilla/5.0';
          const needTranscode = parsed.searchParams.get('transcode') === '1';
          const isHls = parsed.searchParams.get('hls') === '1';
          if (!targetUrl) {
            res.writeHead(400);
            return res.end('Missing url');
          }

          const isGoogleVideo = /googlevideo\.com/i.test(targetUrl);
          const abortCtrl = new AbortController();
          let aborted = false;
          const markAborted = () => {
            if (!aborted) {
              aborted = true;
              abortCtrl.abort();
            }
          };
          res.on('close', () => {
            if (!res.writableEnded) markAborted();
          });
          res.on('error', markAborted);

          async function writeChunkedTo(writable, startByte, endByte) {
            let pos = startByte;
            while (pos <= endByte && !aborted && !writable.destroyed && !writable.writableEnded) {
              const chunkEnd = Math.min(pos + CHUNK_SIZE - 1, endByte);
              const chunk = await fetchGoogleVideoChunk(targetUrl, ua, pos, chunkEnd, abortCtrl.signal);
              if (!chunk.ok || !chunk.buf.length || aborted || writable.destroyed || writable.writableEnded) {
                break;
              }
              const ok = writable.write(chunk.buf);
              if (!ok) {
                const drained = await waitForDrain(writable);
                if (!drained) break;
              }
              pos += chunk.buf.length;
            }
          }

          if (isHls && ffmpegPath) {
            const mp3Buf = await getOrStartHlsTranscode(targetUrl, ua);
            if (aborted || res.destroyed) return;
            return serveBufferWithRange(req, res, mp3Buf, 'audio/mpeg');
          }

          if (needTranscode && ffmpegPath) {
            const probe = await probeTotalLength(targetUrl, ua, abortCtrl.signal);
            if (aborted) return;
            if (!probe.totalLen) {
              res.writeHead(probe.status || 502);
              return res.end('Upstream error');
            }

            // Standard music tracks (<= 25 MB): transcode once into RAM LRU cache -> instant 206 Range seeking
            if (probe.totalLen <= MAX_TRANSCODE_SOURCE_BYTES) {
              const mp3Buf = await getOrStartTranscode(targetUrl, ua, probe.totalLen);
              if (aborted || res.destroyed) return;
              return serveBufferWithRange(req, res, mp3Buf, 'audio/mpeg');
            }

            // Very long tracks (> 25 MB): live ffmpeg streaming fallback
            res.writeHead(200, {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Expose-Headers': 'Content-Type',
              'Content-Type': 'audio/mpeg',
              'Cache-Control': 'no-cache'
            });
            if (req.method === 'HEAD') return res.end();

            const ff = spawn(ffmpegPath, [
              '-i', 'pipe:0',
              '-vn',
              '-c:a', 'libmp3lame',
              '-b:a', '192k',
              '-compression_level', '2',
              '-f', 'mp3',
              'pipe:1'
            ], { stdio: ['pipe', 'pipe', 'ignore'] });

            ff.stdout.pipe(res);
            ff.stdin.on('error', () => {});
            res.on('close', () => {
              if (!res.writableEnded) {
                markAborted();
                try { ff.kill('SIGKILL'); } catch (_) {}
              }
            });

            let startPos = 0;
            if (probe.firstChunk?.buf?.length) {
              const ok = ff.stdin.write(probe.firstChunk.buf);
              if (!ok) await waitForDrain(ff.stdin);
              startPos = probe.firstChunk.buf.length;
            }
            if (startPos < probe.totalLen && !aborted) {
              await writeChunkedTo(ff.stdin, startPos, probe.totalLen - 1);
            }
            try { ff.stdin.end(); } catch (_) {}
            return;
          }

          if (isGoogleVideo) {
            const probe = await probeTotalLength(targetUrl, ua, abortCtrl.signal);
            if (aborted) return;
            const totalLen = probe.totalLen;
            if (!totalLen) {
              res.writeHead(probe.status || 502);
              return res.end('Upstream error');
            }

            const range = req.headers.range ? parseRangeHeader(req.headers.range, totalLen) : null;
            if (range && range.invalid) {
              res.writeHead(416, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
                'Accept-Ranges': 'bytes',
                'Content-Range': `bytes */${totalLen}`
              });
              return res.end();
            }

            const reqStart = range ? range.start : 0;
            const finalEnd = range ? range.end : (totalLen - 1);
            const contentLength = finalEnd - reqStart + 1;

            if (req.method === 'HEAD') {
              const headHeaders = {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
                'Accept-Ranges': 'bytes',
                'Content-Type': extractMimeFromUrl(targetUrl, 'audio/webm'),
                'Content-Length': String(contentLength)
              };
              if (range) {
                headHeaders['Content-Range'] = `bytes ${reqStart}-${finalEnd}/${totalLen}`;
                res.writeHead(206, headHeaders);
              } else {
                res.writeHead(200, headHeaders);
              }
              return res.end();
            }

            // Reuse probed chunk if reqStart === 0 and we already fetched it
            let first = null;
            if (reqStart === 0 && probe.firstChunk?.buf?.length) {
              const sliceEnd = Math.min(probe.firstChunk.buf.length, contentLength);
              first = {
                ok: true,
                buf: probe.firstChunk.buf.subarray(0, sliceEnd),
                contentType: probe.firstChunk.contentType
              };
            } else {
              const firstEnd = Math.min(reqStart + CHUNK_SIZE - 1, finalEnd);
              first = await fetchGoogleVideoChunk(targetUrl, ua, reqStart, firstEnd, abortCtrl.signal);
            }

            if (aborted || res.destroyed) return;
            if (!first.ok || !first.buf.length) {
              res.writeHead(first.status || 502);
              return res.end('Upstream error ' + first.status);
            }

            const outHeaders = {
              'Access-Control-Allow-Origin': '*',
              'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
              'Accept-Ranges': 'bytes',
              'Content-Type': first.contentType || extractMimeFromUrl(targetUrl, 'audio/webm'),
              'Content-Length': String(contentLength),
              'Cache-Control': 'no-cache'
            };
            if (range) {
              outHeaders['Content-Range'] = `bytes ${reqStart}-${finalEnd}/${totalLen}`;
              res.writeHead(206, outHeaders);
            } else {
              res.writeHead(200, outHeaders);
            }

            const ok = res.write(first.buf);
            if (!ok) {
              const drained = await waitForDrain(res);
              if (!drained) return;
            }

            const nextPos = reqStart + first.buf.length;
            if (nextPos <= finalEnd && !aborted && !res.destroyed) {
              await writeChunkedTo(res, nextPos, finalEnd);
            }
            if (!res.writableEnded && !res.destroyed) res.end();
            return;
          }

          // Non-YouTube streams (Audius, etc.)
          const headers = { 'User-Agent': ua };
          if (req.headers.range) headers['Range'] = req.headers.range;
          const upstream = await fetch(targetUrl, { headers, redirect: 'follow', signal: abortCtrl.signal });
          if (aborted || res.destroyed) return;
          const outHeaders = {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
            'Accept-Ranges': 'bytes',
            'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg'
          };
          const cl = upstream.headers.get('content-length');
          const cr = upstream.headers.get('content-range');
          if (cl) outHeaders['Content-Length'] = cl;
          if (cr) outHeaders['Content-Range'] = cr;

          res.writeHead(upstream.status, outHeaders);
          if (req.method === 'HEAD') return res.end();
          if (upstream.body) {
            const nodeStream = Readable.fromWeb(upstream.body);
            nodeStream.on('error', () => { try { res.end(); } catch (_) {} });
            res.on('close', () => { if (!res.writableEnded) { try { nodeStream.destroy(); } catch (_) {} } });
            nodeStream.pipe(res);
          } else {
            res.end();
          }
          return;
        }

        // Serve app static files from www/
        serveStaticFile(parsed.pathname, res);
      } catch (err) {
        if (!res.headersSent) res.writeHead(502);
        if (!res.writableEnded && !res.destroyed) res.end('Proxy error');
      }
    });

    proxyServer.on('error', (err) => {
      if (err.code === 'EADDRINUSE' && port < 17425) {
        proxyServer.close();
        resolve(startLocalServer(port + 1));
      } else {
        proxyServer.listen(0, '127.0.0.1', () => {
          proxyPort = proxyServer.address().port;
          resolve(proxyPort);
        });
      }
    });

    proxyServer.listen(port, '127.0.0.1', () => {
      proxyPort = proxyServer.address().port;
      resolve(proxyPort);
    });
  });
}

function createWindow() {
  const iconPath = path.join(WWW_DIR, 'icons', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 420,
    minHeight: 600,
    title: 'Hait1Music',
    icon: iconPath,
    backgroundColor: '#0b0c15',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false
    }
  });

  // Ensure YouTube IFrame Player requests always carry a valid Referer (prevents Error 153)
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: ['https://www.youtube.com/*', 'https://www.youtube-nocookie.com/*'] },
    (details, callback) => {
      if (!details.requestHeaders['Referer']) {
        details.requestHeaders['Referer'] = `http://127.0.0.1:${proxyPort}/`;
      }
      callback({ requestHeaders: details.requestHeaders });
    }
  );

  mainWindow.loadURL(`http://127.0.0.1:${proxyPort}/index.html`);

  mainWindow.on('close', (e) => {
    if (!isQuitting && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  try {
    const iconPath = path.join(WWW_DIR, 'icons', 'icon.png');
    const img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('Hait1Music');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Открыть Hait1Music', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
      { type: 'separator' },
      { label: 'Пауза / Плей', click: () => mainWindow?.webContents.send('media-key', 'playpause') },
      { label: 'Следующий трек', click: () => mainWindow?.webContents.send('media-key', 'next') },
      { label: 'Предыдущий трек', click: () => mainWindow?.webContents.send('media-key', 'prev') },
      { type: 'separator' },
      { label: 'Выход', click: () => { isQuitting = true; app.quit(); } }
    ]));
    tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus(); });
  } catch (e) {
    console.warn('Tray init skipped:', e.message);
  }
}

ipcMain.on('get-proxy-port', (ev) => {
  ev.returnValue = proxyPort;
});

ipcMain.handle('native-fetch-json', async (_ev, { url, method = 'GET', headers = {}, body = null, timeoutMs = 8000 }) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const opts = { method, headers, signal: ctrl.signal };
    if (body != null) opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    const res = await fetch(url, opts);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
});

ipcMain.handle('native-fetch-text', async (_ev, { url, method = 'GET', headers = {}, timeoutMs = 8000 }) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
});

ipcMain.on('update-discord-rpc', (_ev, payload) => {
  discordRpc.setActivity(payload);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    await startLocalServer(17413);
    createWindow();
    createTray();

    try {
      globalShortcut.register('MediaPlayPause', () => mainWindow?.webContents.send('media-key', 'playpause'));
      globalShortcut.register('MediaNextTrack', () => mainWindow?.webContents.send('media-key', 'next'));
      globalShortcut.register('MediaPreviousTrack', () => mainWindow?.webContents.send('media-key', 'prev'));
    } catch (_) {}
  });

  app.on('before-quit', () => {
    isQuitting = true;
    globalShortcut.unregisterAll();
    discordRpc.destroy();
    if (proxyServer) proxyServer.close();
  });
}
