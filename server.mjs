#!/usr/bin/env node
/**
 * yt-playlist-pwa — Servidor Node.js sin dependencias para descargar playlists
 * de YouTube en M4A (con portada 1:1 y metadatos) + soporte opcional de
 * playlists privadas vía Google OAuth2 PKCE + YouTube Data API v3.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseTrackMetadata,
  cleanTrackName,
  buildFfmpegMetadataArgs,
  runWithConcurrency,
} from './lib/track-meta.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, '.data');
const DOWNLOADS_DIR = path.join(DATA_DIR, 'downloads');
const OAUTH_FILE = path.join(DATA_DIR, 'oauth.json');
const INDEX_FILE = path.join(DATA_DIR, 'downloaded-index.json');

const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const PORT = Number(process.env.PORT) || 8742;
const EXTRA_ORIGINS = (process.env.ALLOW_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const DOWNLOAD_TTL_MIN = Number(process.env.DOWNLOAD_TTL_MIN ?? 30);
const MAX_ACTIVE_JOBS = Number(process.env.MAX_ACTIVE_JOBS) || 3;
const MAX_BATCH_TRACKS = Number(process.env.MAX_BATCH_TRACKS) || 60;
const TRACK_CONCURRENCY = Math.max(1, Math.min(6, Number(process.env.TRACK_CONCURRENCY) || 3));
const COOKIES_FILE = path.join(DATA_DIR, 'cookies.txt');

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (EXTRA_ORIGINS.includes('*') || EXTRA_ORIGINS.includes(origin)) return true;
  if (origin === 'https://dannybaanks.github.io') return true;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(:\d+)?$/i.test(origin)) return true;
  return false;
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-YT-Session');
  }
}

function safeReturnTo(raw) {
  if (!raw) return '/';
  try {
    const u = new URL(raw);
    if (isAllowedOrigin(u.origin)) return `${u.origin}${u.pathname}`;
  } catch {}
  return '/';
}

const OAUTH_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OAUTH_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const OAUTH_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const YT_API_BASE = 'https://www.googleapis.com/youtube/v3';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.m4a': 'audio/mp4',
  '.zip': 'application/zip',
};

const MUSIC_TOPICS = new Set([
  'Music', 'Pop_music', 'Rock_music', 'Hip_hop_music', 'Electronic_music',
  'Rhythm_and_blues', 'Soul_music', 'Jazz', 'Classical_music', 'Country_music',
  'Reggae', 'Music_of_Latin_America', 'Music_of_Asia', 'Music_of_Africa',
  'Christian_music', 'Independent_music', 'Heavy_metal', 'Blues', 'Folk_music',
  'Funk', 'Disco', 'House_music', 'Techno', 'Soundtrack', 'Opera', 'Singing', 'Vocal_music',
]);

const UNAVAILABLE_TITLES = new Set([
  '[Private video]', '[Deleted video]', 'Private video', 'Deleted video',
]);

await fsp.mkdir(DOWNLOADS_DIR, { recursive: true });

// Soporte opcional de cookies.txt en la nube (YTDLP_COOKIES_B64) para evitar bloqueos anti-bot en datacenter
if (process.env.YTDLP_COOKIES_B64) {
  try {
    const decoded = Buffer.from(process.env.YTDLP_COOKIES_B64.trim(), 'base64');
    await fsp.writeFile(COOKIES_FILE, decoded, { mode: 0o600 });
  } catch (err) {
    console.warn('No se pudo decodificar YTDLP_COOKIES_B64:', err.message);
  }
}

function ytdlpBaseArgs() {
  const args = ['--js-runtimes', 'node'];
  if (fs.existsSync(COOKIES_FILE)) {
    args.push('--cookies', COOKIES_FILE);
  } else {
    args.push('--extractor-args', 'youtube:player_client=tv_embedded,android_vr,web');
  }
  return args;
}

function extractVideoId(input) {
  try {
    const u = new URL(input);
    if (u.hostname === 'youtu.be') return u.pathname.replace(/^\/+/, '').split('/')[0] || null;
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
  } catch {}
  return null;
}

function formatYtDlpError(stderr, code) {
  const lines = String(stderr || '').trim().split('\n').filter(Boolean);
  const errLine = [...lines].reverse().find((l) => /ERROR:/i.test(l)) || lines[lines.length - 1] || `yt-dlp salió con código ${code}`;
  if (/not a bot|Sign in to confirm/i.test(errLine)) {
    return 'YouTube bloqueó esta IP de servidor (anti-bot). Configura YTDLP_COOKIES_B64 en Render o usa el servidor en local.';
  }
  return errLine.replace(/^ERROR:\s*/i, '');
}

// ---------------------------------------------------------------------------
// Binarios externos (yt-dlp, ffmpeg, zip)
// ---------------------------------------------------------------------------

function findBin(name) {
  const home = process.env.HOME || '';
  const candidates = [
    path.join(home, '.local/bin', name),
    path.join(home, 'bin', name),
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
    name,
  ];
  for (const p of candidates) {
    if (p === name) return name;
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return name;
}

const YTDLP_BIN = findBin('yt-dlp');
const FFMPEG_BIN = findBin('ffmpeg');
const ZIP_BIN = findBin('zip');

function execCollect(bin, args, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${path.basename(bin)} excedió el tiempo límite (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Índice de IDs ya descargados + limpieza de nombres
// ---------------------------------------------------------------------------

async function readDownloadedIndex() {
  try {
    const raw = await fsp.readFile(INDEX_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeDownloadedIndex(map) {
  await fsp.writeFile(INDEX_FILE, JSON.stringify(map, null, 2), 'utf8');
}

function classifyTrack({ title = '', channel = '', duration = null, topicCategories = [], categoryId = null }) {
  const evidence = [];
  let score = 0;

  if (channel && / - Topic$/i.test(channel)) {
    score += 45;
    evidence.push('canal Topic');
  }
  if (channel && /VEVO$/i.test(channel)) {
    score += 35;
    evidence.push('canal VEVO');
  }
  if (categoryId === '10') {
    score += 35;
    evidence.push('categoría Música');
  }
  for (const url of topicCategories || []) {
    const slug = String(url).split('/').pop();
    if (MUSIC_TOPICS.has(slug)) {
      score += 30;
      evidence.push(`tema ${slug}`);
      break;
    }
  }
  if (/\b(official\s*(music\s*)?video|official\s*audio|lyrics?|ft\.|feat\.|remix|prod\.)\b/i.test(title)) {
    score += 20;
    evidence.push('patrón musical');
  }
  if (typeof duration === 'number') {
    if (duration > 0 && duration <= 62) {
      return { label: 'short', confidence: 80, evidence: ['duración ≤ 62s'] };
    }
    if (duration >= 90 && duration <= 600) {
      score += 15;
      evidence.push('duración estándar');
    } else if (duration > 1200) {
      score -= 25;
    }
  }

  if (score >= 30) {
    return { label: 'music', confidence: Math.min(99, 50 + score), evidence };
  }
  return { label: 'video', confidence: 55, evidence: evidence.length ? evidence : ['video general'] };
}

function parseIsoDuration(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

// ---------------------------------------------------------------------------
// OAuth2 PKCE + YouTube Data API v3 (Opcional, por sesión de usuario)
// Configurado del lado del servidor con GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
// (o .data/oauth.json en local).
// ---------------------------------------------------------------------------

const pendingOAuth = new Map(); // state -> { verifier, redirectUri, returnTo, createdAt }
const oauthSessions = new Map(); // sessionId -> { refreshToken, accessToken, expiresAt, createdAt }

async function getOAuthClientCreds() {
  const envId = (process.env.GOOGLE_CLIENT_ID || '').trim();
  const envSecret = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
  if (envId) return { clientId: envId, clientSecret: envSecret };
  try {
    const raw = await fsp.readFile(OAUTH_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      clientId: String(parsed.clientId || '').trim(),
      clientSecret: String(parsed.clientSecret || '').trim(),
    };
  } catch {
    return { clientId: '', clientSecret: '' };
  }
}

function getSessionFromReq(req) {
  const sid = String(req.headers['x-yt-session'] || '').trim();
  if (!sid) return null;
  const sess = oauthSessions.get(sid);
  return sess ? { sid, ...sess } : null;
}

function getPublicOrigin(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || `${HOST}:${PORT}`).split(',')[0].trim();
  return `${proto}://${host}`;
}

async function getAccessToken(req) {
  const sess = getSessionFromReq(req);
  if (!sess) throw new Error('Conecta tu cuenta de YouTube primero.');
  if (sess.accessToken && sess.expiresAt && Date.now() < sess.expiresAt - 60_000) {
    return sess.accessToken;
  }
  const { clientId, clientSecret } = await getOAuthClientCreds();
  if (!clientId || !sess.refreshToken) {
    throw new Error('Tu sesión de YouTube expiró. Vuelve a conectar.');
  }
  const params = new URLSearchParams({
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: sess.refreshToken,
  });
  if (clientSecret) params.set('client_secret', clientSecret);

  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error('Tu sesión de YouTube expiró. Vuelve a conectar.');
  }
  const stored = oauthSessions.get(sess.sid);
  if (stored) {
    stored.accessToken = data.access_token;
    stored.expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  }
  return data.access_token;
}

async function ytApiFetch(endpoint, params, token) {
  const url = new URL(`${YT_API_BASE}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message || `YouTube API devolvió ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

async function listUserPlaylistsOAuth(req) {
  const token = await getAccessToken(req);
  const list = [
    { id: 'LM', title: 'Me gusta (YouTube Music)', itemCount: null, privacy: 'private', special: true },
    { id: 'LL', title: 'Videos que me gustan', itemCount: null, privacy: 'private', special: true },
  ];

  let pageToken = null;
  for (let page = 0; page < 5; page++) {
    const data = await ytApiFetch('playlists', {
      part: 'snippet,contentDetails,status',
      mine: 'true',
      maxResults: 50,
      ...(pageToken ? { pageToken } : {}),
    }, token);

    for (const item of data.items || []) {
      list.push({
        id: item.id,
        title: item.snippet?.title || 'Sin nombre',
        itemCount: item.contentDetails?.itemCount ?? 0,
        privacy: item.status?.privacyStatus || 'private',
        thumbnail: item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || null,
        special: false,
      });
    }
    pageToken = data.nextPageToken || null;
    if (!pageToken) break;
  }
  return list;
}

async function listPlaylistItemsOAuth(req, playlistId, fallbackTitle = 'Playlist') {
  const token = await getAccessToken(req);
  const rawItems = [];
  let pageToken = null;

  for (let page = 0; page < 20; page++) {
    const data = await ytApiFetch('playlistItems', {
      part: 'snippet,contentDetails,status',
      playlistId,
      maxResults: 50,
      ...(pageToken ? { pageToken } : {}),
    }, token);

    for (const item of data.items || []) {
      const videoId = item.contentDetails?.videoId || item.snippet?.resourceId?.videoId;
      if (!videoId) continue;
      const title = item.snippet?.title || '';
      const available = !UNAVAILABLE_TITLES.has(title) && item.status?.privacyStatus !== 'private';
      rawItems.push({
        id: videoId,
        title,
        channel: item.snippet?.videoOwnerChannelTitle || item.snippet?.channelTitle || '',
        thumbnail:
          item.snippet?.thumbnails?.medium?.url ||
          item.snippet?.thumbnails?.high?.url ||
          item.snippet?.thumbnails?.default?.url ||
          `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        available,
      });
    }
    pageToken = data.nextPageToken || null;
    if (!pageToken) break;
  }

  // Enriquecer con duración y temas en lotes de 50
  const metaById = new Map();
  for (let i = 0; i < rawItems.length; i += 50) {
    const ids = rawItems.slice(i, i + 50).map((x) => x.id).join(',');
    try {
      const vdata = await ytApiFetch('videos', {
        part: 'contentDetails,snippet,topicDetails',
        id: ids,
      }, token);
      for (const v of vdata.items || []) {
        metaById.set(v.id, {
          duration: parseIsoDuration(v.contentDetails?.duration),
          categoryId: v.snippet?.categoryId || null,
          topicCategories: v.topicDetails?.topicCategories || [],
          channel: v.snippet?.channelTitle || null,
        });
      }
    } catch {}
  }

  const downloadedIndex = await readDownloadedIndex();
  const entries = rawItems.map((item, idx) => {
    const m = metaById.get(item.id) || {};
    const channel = m.channel || item.channel;
    const duration = m.duration ?? null;
    const kind = classifyTrack({
      title: item.title,
      channel,
      duration,
      topicCategories: m.topicCategories,
      categoryId: m.categoryId,
    });
    const parsedMeta = parseTrackMetadata(item.title, channel, fallbackTitle);
    return {
      id: item.id,
      title: item.title,
      cleanName: parsedMeta.cleanName,
      cleanTitle: parsedMeta.title,
      cleanArtist: parsedMeta.artist,
      cleanAlbum: parsedMeta.album,
      url: `https://www.youtube.com/watch?v=${item.id}`,
      channel,
      duration,
      thumbnail: item.thumbnail,
      index: idx + 1,
      available: item.available,
      downloaded: Boolean(downloadedIndex[item.id] && fs.existsSync(path.join(DOWNLOADS_DIR, downloadedIndex[item.id]))),
      kind,
    };
  });

  return {
    title: fallbackTitle,
    kind: 'playlist',
    total: entries.length,
    entries,
  };
}

// ---------------------------------------------------------------------------
// Resolución pública / búsqueda con yt-dlp
// ---------------------------------------------------------------------------

async function resolveWithYtDlp(input) {
  const q = String(input || '').trim();
  if (!q) throw new Error('Pega un enlace de playlist o video de YouTube, o escribe una búsqueda.');

  const isUrl = /^https?:\/\//i.test(q);
  const target = isUrl ? q : `ytsearch15:${q}`;

  const { code, stdout, stderr } = await execCollect(
    YTDLP_BIN,
    [...ytdlpBaseArgs(), '--flat-playlist', '-J', '--no-warnings', '--ignore-errors', target],
    60000,
  );

  let data = null;
  if (stdout.trim()) {
    try {
      data = JSON.parse(stdout);
    } catch {
      data = null;
    }
  }

  // Fallback oEmbed para videos individuales si yt-dlp devolvió null en IP de datacenter
  if (!data || typeof data !== 'object') {
    const vid = isUrl && !/[?&]list=/.test(q) ? extractVideoId(q) : null;
    if (vid) {
      try {
        const oe = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${vid}`)}&format=json`);
        if (oe.ok) {
          const meta = await oe.json();
          data = {
            id: vid,
            title: meta.title || 'Video de YouTube',
            channel: meta.author_name || '',
            thumbnail: meta.thumbnail_url || `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
            webpage_url: `https://www.youtube.com/watch?v=${vid}`,
          };
        }
      } catch {}
    }
  }

  if (!data || typeof data !== 'object') {
    throw new Error(formatYtDlpError(stderr, code));
  }

  const downloadedIndex = await readDownloadedIndex();
  const rawList = Array.isArray(data.entries) ? data.entries.filter(Boolean) : [data];

  const playlistTitle = data.title || (isUrl ? 'Playlist de YouTube' : `Resultados para “${q}”`);

  const entries = rawList
    .filter((e) => e && (e.id || e.url))
    .map((e, idx) => {
      const id = String(e.id || '').trim();
      const title = String(e.title || 'Sin título');
      const channel = e.channel || e.uploader || '';
      const duration = typeof e.duration === 'number' ? e.duration : null;
      const available = !UNAVAILABLE_TITLES.has(title) && e.availability !== 'private';
      const thumb =
        (Array.isArray(e.thumbnails) && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : null) ||
        e.thumbnail ||
        (id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null);
      const url = id && id.length === 11
        ? `https://www.youtube.com/watch?v=${id}`
        : (e.webpage_url || e.url || q);
      const parsedMeta = parseTrackMetadata(title, channel, Array.isArray(data.entries) && isUrl ? playlistTitle : (e.album || ''));

      return {
        id: id || `track_${idx}`,
        title,
        cleanName: parsedMeta.cleanName,
        cleanTitle: parsedMeta.title,
        cleanArtist: parsedMeta.artist,
        cleanAlbum: parsedMeta.album,
        url,
        channel,
        duration,
        thumbnail: thumb,
        index: idx + 1,
        available,
        downloaded: Boolean(downloadedIndex[id] && fs.existsSync(path.join(DOWNLOADS_DIR, downloadedIndex[id]))),
        kind: classifyTrack({ title, channel, duration }),
      };
    });

  if (!entries.length) {
    throw new Error('No se encontraron pistas en ese enlace o búsqueda.');
  }

  return {
    title: playlistTitle,
    kind: Array.isArray(data.entries) ? (isUrl ? 'playlist' : 'search') : 'video',
    total: entries.length,
    entries,
  };
}

// ---------------------------------------------------------------------------
// Cola de descarga con progreso SSE + empaquetado ZIP
// ---------------------------------------------------------------------------

const jobs = new Map(); // jobId -> job state

function emitJob(job, event, payload) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  job.lastEvent = { event, payload };
  for (const res of job.clients) {
    try {
      res.write(msg);
    } catch {}
  }
}

function uniqueFilename(baseName, ext = '.m4a') {
  const safe = baseName.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || 'Pista';
  return `${safe}${ext}`;
}

let indexWriteLock = Promise.resolve();
function recordDownloadedTrack(trackId, fileName) {
  indexWriteLock = indexWriteLock.then(async () => {
    const idxMap = await readDownloadedIndex();
    idxMap[trackId] = fileName;
    await writeDownloadedIndex(idxMap);
  }).catch(() => {});
  return indexWriteLock;
}

/**
 * Reescribe los átomos MP4 (`©nam`, `©ART`, `©alb`, `aART`) con FFmpeg sin
 * recodificar audio ni portada (`-c copy`), para que `readMP4` de ISyMusic
 * lea Título, Artista y Álbum limpios en lugar del título crudo de YouTube.
 */
async function stampCleanMp4Atoms(filePath, { title, artist, album }) {
  const tmpPath = `${filePath}.tagging.m4a`;
  try {
    const metaArgs = buildFfmpegMetadataArgs({ title, artist, album });
    const args = [
      '-y',
      '-i', filePath,
      '-map', '0',
      '-c', 'copy',
      ...metaArgs,
      tmpPath,
    ];
    const { code } = await execCollect(FFMPEG_BIN, args, 30000);
    if (code === 0 && fs.existsSync(tmpPath)) {
      await fsp.rename(tmpPath, filePath);
    } else {
      await fsp.unlink(tmpPath).catch(() => {});
    }
  } catch {
    await fsp.unlink(tmpPath).catch(() => {});
  }
}

function calcJobOverallPercent(job) {
  const total = job.tracks.length || 1;
  let sum = 0;
  for (const t of job.tracks) {
    sum += job.progressByTrack.get(t.id) ?? 0;
  }
  return Math.max(4, Math.min(100, Number((sum / total).toFixed(1))));
}

function emitJobProgress(job, track, trackIndex, stage, trackPct) {
  job.progressByTrack.set(track.id, Math.max(0, Math.min(100, trackPct)));
  const activeCount = job.activeChildren.size;
  emitJob(job, 'progress', {
    index: job.completed.length + job.failed.length + 1,
    trackIndex,
    total: job.tracks.length,
    trackId: track.id,
    title: track.cleanName || track.title,
    stage,
    percent: trackPct,
    overallPercent: calcJobOverallPercent(job),
    activeWorkers: activeCount,
    completed: job.completed.length,
    failed: job.failed.length,
  });
}

function downloadTrackWithYtDlp(track, trackIndex, job) {
  return new Promise(async (resolve, reject) => {
    const index = await readDownloadedIndex();
    const existingName = index[track.id];
    if (existingName && fs.existsSync(path.join(DOWNLOADS_DIR, existingName))) {
      job.progressByTrack.set(track.id, 100);
      return resolve({ fileName: existingName, reused: true });
    }

    const parsed = parseTrackMetadata(track.title, track.channel, job.playlistTitle);
    const cleanTitle = (track.cleanTitle || parsed.title || '').trim();
    const cleanArtist = (track.cleanArtist || parsed.artist || '').trim();
    const cleanAlbum = (track.cleanAlbum !== undefined ? track.cleanAlbum : parsed.album || '').trim();
    const displayCleanName = track.cleanName || parsed.cleanName || track.title;

    const finalName = uniqueFilename(displayCleanName, '.m4a');
    const stem = finalName.replace(/\.m4a$/i, '');
    const outTemplate = path.join(DOWNLOADS_DIR, `${stem}.%(ext)s`);

    const args = [
      ...ytdlpBaseArgs(),
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '--extract-audio',
      '--audio-format', 'm4a',
      '--audio-quality', '0',
      '--embed-metadata',
      '--embed-thumbnail',
      '--convert-thumbnails', 'jpg',
      '--ppa', "ThumbnailsConvertor+ffmpeg_o:-vf crop='min(iw,ih)':'min(iw,ih)'",
      '--newline',
      '--progress',
      '--no-playlist',
      '--no-warnings',
      '--ffmpeg-location', path.dirname(FFMPEG_BIN),
      '-o', outTemplate,
      track.url,
    ];

    const child = spawn(YTDLP_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    job.activeChildren.add(child);

    let stderrBuf = '';
    const onLine = (line) => {
      const m = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
      if (m) {
        const pct = Math.min(92, Math.max(4, parseFloat(m[1]) * 0.92));
        emitJobProgress(job, track, trackIndex, 'Descargando audio…', pct);
      } else if (/\[ExtractAudio\]|\[EmbedThumbnail\]|\[Metadata\]/.test(line)) {
        emitJobProgress(job, track, trackIndex, 'Incrustando portada 1:1 y átomos ISyMusic…', 95);
      }
    };

    let stdoutCarry = '';
    child.stdout.on('data', (chunk) => {
      stdoutCarry += chunk.toString('utf8');
      const lines = stdoutCarry.split(/\r?\n/);
      stdoutCarry = lines.pop() || '';
      for (const l of lines) onLine(l);
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      job.activeChildren.delete(child);
      reject(err);
    });

    child.on('close', async (code) => {
      job.activeChildren.delete(child);
      if (job.cancelled) {
        return reject(new Error('Cancelado'));
      }
      const expectedPath = path.join(DOWNLOADS_DIR, finalName);
      if (code === 0 && fs.existsSync(expectedPath)) {
        emitJobProgress(job, track, trackIndex, 'Sellando átomos MP4 para ISyMusic…', 98);
        await stampCleanMp4Atoms(expectedPath, {
          title: cleanTitle,
          artist: cleanArtist,
          album: cleanAlbum,
        });
        job.progressByTrack.set(track.id, 100);
        await recordDownloadedTrack(track.id, finalName);
        return resolve({
          fileName: finalName,
          reused: false,
          meta: { title: cleanTitle, artist: cleanArtist, album: cleanAlbum },
        });
      }
      const errLine = formatYtDlpError(stderrBuf, code);
      reject(new Error(errLine));
    });
  });
}

async function runJob(job) {
  job.status = 'running';
  const concurrency = Math.min(TRACK_CONCURRENCY, job.tracks.length || 1);

  await runWithConcurrency(
    job.tracks,
    concurrency,
    async (track, i) => {
      if (job.cancelled) return;
      const trackIndex = i + 1;
      emitJobProgress(job, track, trackIndex, 'Preparando pista…', 4);

      try {
        const { fileName, reused, meta } = await downloadTrackWithYtDlp(track, trackIndex, job);
        const item = {
          trackId: track.id,
          title: track.cleanName || track.title,
          fileName,
          reused,
          meta,
        };
        job.completed.push(item);
        emitJob(job, 'track_done', {
          ...item,
          index: job.completed.length + job.failed.length,
          trackIndex,
          total: job.tracks.length,
          overallPercent: calcJobOverallPercent(job),
          completed: job.completed.length,
          failed: job.failed.length,
        });
      } catch (err) {
        if (job.cancelled) return;
        job.progressByTrack.set(track.id, 100);
        job.failed.push({
          trackId: track.id,
          title: track.cleanName || track.title,
          error: err.message || String(err),
        });
        emitJob(job, 'track_error', {
          trackId: track.id,
          title: track.cleanName || track.title,
          error: err.message || String(err),
          index: job.completed.length + job.failed.length,
          trackIndex,
          total: job.tracks.length,
          overallPercent: calcJobOverallPercent(job),
          completed: job.completed.length,
          failed: job.failed.length,
        });
      }
    },
    () => job.cancelled,
  );

  job.status = job.cancelled ? 'cancelled' : 'done';
  emitJob(job, job.cancelled ? 'cancelled' : 'done', {
    jobId: job.id,
    completed: job.completed,
    failed: job.failed,
  });

  for (const res of job.clients) {
    try { res.end(); } catch {}
  }
  job.clients.clear();
}

// ---------------------------------------------------------------------------
// Helpers HTTP
// ---------------------------------------------------------------------------

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('Cuerpo demasiado grande'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

function contentDisposition(filename) {
  const fallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

async function serveFileDownload(res, filePath, downloadName, mime) {
  const stat = await fsp.stat(filePath);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Content-Disposition': contentDisposition(downloadName),
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(filePath).pipe(res);
}

// ---------------------------------------------------------------------------
// Router HTTP
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  try {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    // API: Health
    if (req.method === 'GET' && pathname === '/api/health') {
      const { clientId } = await getOAuthClientCreds();
      const sess = getSessionFromReq(req);
      return sendJson(res, 200, {
        ok: true,
        ytdlp: YTDLP_BIN,
        ffmpeg: FFMPEG_BIN,
        oauth: {
          configured: Boolean(clientId),
          connected: Boolean(clientId && sess),
        },
        redirectUri: `${getPublicOrigin(req)}/api/oauth/callback`,
      });
    }

    // API: Resolve public URL / search
    if (req.method === 'POST' && pathname === '/api/resolve') {
      const body = await readJsonBody(req);
      const info = await resolveWithYtDlp(body.query);
      return sendJson(res, 200, info);
    }

    // API: OAuth status
    if (req.method === 'GET' && pathname === '/api/oauth/status') {
      const { clientId } = await getOAuthClientCreds();
      const sess = getSessionFromReq(req);
      return sendJson(res, 200, {
        configured: Boolean(clientId),
        connected: Boolean(clientId && sess),
      });
    }

    // API: OAuth start PKCE
    if (req.method === 'GET' && pathname === '/api/oauth/start') {
      const { clientId } = await getOAuthClientCreds();
      if (!clientId) {
        return sendJson(res, 503, { error: 'El inicio de sesión con YouTube aún no está activado en el servidor.' });
      }
      const state = crypto.randomBytes(16).toString('hex');
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const redirectUri = `${getPublicOrigin(req)}/api/oauth/callback`;
      const returnTo = safeReturnTo(url.searchParams.get('returnTo'));

      pendingOAuth.set(state, { verifier, redirectUri, returnTo, createdAt: Date.now() });
      for (const [k, v] of pendingOAuth) {
        if (Date.now() - v.createdAt > 15 * 60 * 1000) pendingOAuth.delete(k);
      }

      const authUrl = new URL(OAUTH_AUTHORIZE_URL);
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', OAUTH_SCOPE);
      authUrl.searchParams.set('access_type', 'offline');
      authUrl.searchParams.set('prompt', 'consent');
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      authUrl.searchParams.set('state', state);

      return sendJson(res, 200, { authUrl: authUrl.toString() });
    }

    // API: OAuth callback
    if (req.method === 'GET' && pathname === '/api/oauth/callback') {
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');

      const pending = state && pendingOAuth.get(state);
      const back = pending?.returnTo || '/';
      if (error) {
        res.writeHead(302, { Location: `${back}#oauth=error&msg=${encodeURIComponent(error)}` });
        return res.end();
      }
      if (!pending || !code) {
        res.writeHead(302, { Location: `${back}#oauth=error&msg=Estado+OAuth+inválido` });
        return res.end();
      }
      pendingOAuth.delete(state);

      const { clientId, clientSecret } = await getOAuthClientCreds();
      const params = new URLSearchParams({
        client_id: clientId,
        code,
        code_verifier: pending.verifier,
        grant_type: 'authorization_code',
        redirect_uri: pending.redirectUri,
      });
      if (clientSecret) params.set('client_secret', clientSecret);

      const tokenRes = await fetch(OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params,
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.access_token) {
        const msg = tokenData.error_description || tokenData.error || 'Google no completó el inicio de sesión.';
        res.writeHead(302, { Location: `${back}#oauth=error&msg=${encodeURIComponent(msg)}` });
        return res.end();
      }

      const sid = crypto.randomBytes(24).toString('base64url');
      oauthSessions.set(sid, {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || null,
        expiresAt: Date.now() + Number(tokenData.expires_in || 3600) * 1000,
        createdAt: Date.now(),
      });
      res.writeHead(302, { Location: `${back}#oauth=ok&session=${encodeURIComponent(sid)}` });
      return res.end();
    }

    // API: OAuth disconnect
    if (req.method === 'POST' && pathname === '/api/oauth/disconnect') {
      const sess = getSessionFromReq(req);
      if (sess) {
        const tokenToRevoke = sess.refreshToken || sess.accessToken;
        if (tokenToRevoke) {
          try {
            await fetch(`${OAUTH_REVOKE_URL}?token=${encodeURIComponent(tokenToRevoke)}`, { method: 'POST' });
          } catch {}
        }
        oauthSessions.delete(sess.sid);
      }
      const { clientId } = await getOAuthClientCreds();
      return sendJson(res, 200, { configured: Boolean(clientId), connected: false });
    }

    // API: OAuth playlists
    if (req.method === 'GET' && pathname === '/api/oauth/playlists') {
      const playlists = await listUserPlaylistsOAuth(req);
      return sendJson(res, 200, { playlists });
    }

    // API: OAuth playlist items
    const plMatch = pathname.match(/^\/api\/oauth\/playlists\/([^/]+)$/);
    if (req.method === 'GET' && plMatch) {
      const playlistId = decodeURIComponent(plMatch[1]);
      const title = url.searchParams.get('title') || 'Playlist';
      const info = await listPlaylistItemsOAuth(req, playlistId, title);
      return sendJson(res, 200, info);
    }

    // API: Start download job
    if (req.method === 'POST' && pathname === '/api/jobs') {
      const body = await readJsonBody(req);
      const tracks = Array.isArray(body.tracks) ? body.tracks.filter((t) => t && t.url) : [];
      if (!tracks.length) {
        return sendJson(res, 400, { error: 'Selecciona al menos una canción.' });
      }
      if (tracks.length > MAX_BATCH_TRACKS) {
        return sendJson(res, 400, { error: `Máximo ${MAX_BATCH_TRACKS} canciones por lote.` });
      }
      const runningCount = [...jobs.values()].filter((j) => j.status === 'running' || j.status === 'queued').length;
      if (runningCount >= MAX_ACTIVE_JOBS) {
        return sendJson(res, 429, { error: 'El servidor está ocupado con otras descargas. Intenta de nuevo en un momento.' });
      }
      const jobId = crypto.randomBytes(8).toString('hex');
      const job = {
        id: jobId,
        playlistTitle: String(body.playlistTitle || 'Playlist'),
        tracks,
        status: 'queued',
        createdAt: Date.now(),
        currentIndex: 0,
        completed: [],
        failed: [],
        cancelled: false,
        activeChildren: new Set(),
        progressByTrack: new Map(),
        clients: new Set(),
        lastEvent: null,
      };
      jobs.set(jobId, job);
      runJob(job);
      return sendJson(res, 201, { jobId, concurrency: Math.min(TRACK_CONCURRENCY, tracks.length) });
    }

    // API: Job SSE stream
    const sseMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/events$/);
    if (req.method === 'GET' && sseMatch) {
      const job = jobs.get(sseMatch[1]);
      if (!job) return sendJson(res, 404, { error: 'Trabajo no encontrado' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');

      if (job.status === 'done' || job.status === 'cancelled') {
        res.write(`event: ${job.status}\ndata: ${JSON.stringify({ jobId: job.id, completed: job.completed, failed: job.failed })}\n\n`);
        return res.end();
      }
      if (job.lastEvent) {
        res.write(`event: ${job.lastEvent.event}\ndata: ${JSON.stringify(job.lastEvent.payload)}\n\n`);
      }

      job.clients.add(res);
      req.on('close', () => job.clients.delete(res));
      return;
    }

    // API: Cancel job
    const cancelMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && cancelMatch) {
      const job = jobs.get(cancelMatch[1]);
      if (!job) return sendJson(res, 404, { error: 'Trabajo no encontrado' });
      job.cancelled = true;
      for (const child of job.activeChildren) {
        try { child.kill('SIGTERM'); } catch {}
      }
      job.activeChildren.clear();
      return sendJson(res, 200, { ok: true });
    }

    // API: Download ZIP of completed tracks in a job
    const zipMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/zip$/);
    if (req.method === 'GET' && zipMatch) {
      const job = jobs.get(zipMatch[1]);
      if (!job || !job.completed.length) {
        return sendJson(res, 404, { error: 'No hay pistas listas para empaquetar.' });
      }
      const files = job.completed
        .map((c) => path.join(DOWNLOADS_DIR, c.fileName))
        .filter((p) => fs.existsSync(p));
      if (!files.length) {
        return sendJson(res, 404, { error: 'Los archivos ya no existen en disco.' });
      }
      const safeTitle = job.playlistTitle.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || 'Playlist';
      const zipPath = path.join(DATA_DIR, `batch_${job.id}.zip`);
      try { await fsp.unlink(zipPath); } catch {}

      const { code, stderr } = await execCollect(ZIP_BIN, ['-0', '-j', zipPath, ...files], 120000);
      if (code !== 0) {
        return sendJson(res, 500, { error: `Error al crear ZIP: ${stderr}` });
      }
      await serveFileDownload(res, zipPath, `${safeTitle}.zip`, MIME['.zip']);
      res.on('close', () => { fsp.unlink(zipPath).catch(() => {}); });
      return;
    }

    // API: List downloaded files
    if (req.method === 'GET' && pathname === '/api/downloads') {
      const entries = await fsp.readdir(DOWNLOADS_DIR);
      const files = [];
      for (const name of entries) {
        if (!name.endsWith('.m4a')) continue;
        const stat = await fsp.stat(path.join(DOWNLOADS_DIR, name));
        files.push({
          name,
          size: stat.size,
          mtime: stat.mtimeMs,
        });
      }
      files.sort((a, b) => b.mtime - a.mtime);
      return sendJson(res, 200, { files });
    }

    // API: Download or delete a specific file from downloads
    const dlMatch = pathname.match(/^\/api\/downloads\/([^/]+)$/);
    if (dlMatch) {
      const fileName = path.basename(decodeURIComponent(dlMatch[1]));
      const fullPath = path.join(DOWNLOADS_DIR, fileName);
      if (!fullPath.startsWith(DOWNLOADS_DIR) || !fs.existsSync(fullPath)) {
        return sendJson(res, 404, { error: 'Archivo no encontrado' });
      }
      if (req.method === 'GET') {
        return await serveFileDownload(res, fullPath, fileName, MIME['.m4a']);
      }
      if (req.method === 'DELETE') {
        await fsp.unlink(fullPath);
        const idx = await readDownloadedIndex();
        for (const [k, v] of Object.entries(idx)) {
          if (v === fileName) delete idx[k];
        }
        await writeDownloadedIndex(idx);
        return sendJson(res, 200, { ok: true });
      }
    }

    // Static PWA files
    if (req.method === 'GET' || req.method === 'HEAD') {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.join(PUBLIC_DIR, path.normalize(rel));
      if (!fullPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath).toLowerCase();
        const stat = fs.statSync(fullPath);
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Content-Length': stat.size,
          'Cache-Control': ext === '.html' || rel === 'sw.js' ? 'no-cache' : 'public, max-age=3600',
        });
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(fullPath).pipe(res);
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (err) {
    sendJson(res, 500, { error: err?.message || 'Error interno del servidor' });
  }
});

// Limpieza automática de archivos viejos en la nube (TTL en minutos)
if (DOWNLOAD_TTL_MIN > 0) {
  const ttlMs = DOWNLOAD_TTL_MIN * 60 * 1000;
  setInterval(async () => {
    const now = Date.now();
    try {
      const entries = await fsp.readdir(DOWNLOADS_DIR);
      const removed = new Set();
      for (const name of entries) {
        const p = path.join(DOWNLOADS_DIR, name);
        const st = await fsp.stat(p).catch(() => null);
        if (st && st.isFile() && now - st.mtimeMs > ttlMs) {
          await fsp.unlink(p).catch(() => {});
          removed.add(name);
        }
      }
      if (removed.size) {
        const idx = await readDownloadedIndex();
        for (const [k, v] of Object.entries(idx)) {
          if (removed.has(v)) delete idx[k];
        }
        await writeDownloadedIndex(idx);
      }
      for (const [id, j] of jobs) {
        if ((j.status === 'done' || j.status === 'cancelled') && now - (j.createdAt || 0) > ttlMs) {
          jobs.delete(id);
        }
      }
    } catch {}
  }, 5 * 60 * 1000).unref();
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`El puerto ${PORT} ya está en uso. Prueba con otro: PORT=8743 node server.mjs`);
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`ISyTube escuchando en http://${HOST}:${PORT}`);
  console.log(`yt-dlp: ${YTDLP_BIN} | ffmpeg: ${FFMPEG_BIN} | zip: ${ZIP_BIN}`);
});
