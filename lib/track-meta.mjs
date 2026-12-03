/**
 * Limpieza y estructuración de metadatos para compatibilidad directa con
 * el lector MP4 (`readMP4` -> `©nam`, `©ART`, `©alb`, `aART`) y el parser de
 * nombres (`parseFileName`) de ISyMusic.
 */

const NOISE_PARENS_RE =
  /\s*[\(\[]\s*(?:official\s*(?:music\s*)?video|official\s*audio|video\s*oficial|audio\s*oficial|lyric\s*video|lyrics?|letra|hd|4k|hq|visualizer|en\s*vivo(?:\s*oficial)?|live(?:\s*session|\s*performance)?|remastered(?:\s*\d{4})?|explicit|clean|m\/v|mv|full\s*audio|video\s*lyric)\s*[\)\]]/gi;

const TRAILING_PIPE_RE = /\s*\|\s*[^|]{2,45}$/g;
const YOUTUBE_ID_BRACKET_RE = /\s*\[[A-Za-z0-9_-]{8,}\]/g;
const FORBIDDEN_FS_RE = /[\\/:*?"<>|]/g;

/**
 * Limpia el nombre de un canal de YouTube quitando sufijos automáticos
 * como "- Topic", "VEVO", "Official", etc.
 */
export function cleanChannelName(rawChannel) {
  let c = String(rawChannel || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s+Official$/i, '')
    .replace(/\s+Oficial$/i, '')
    .replace(FORBIDDEN_FS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Si quedó pegado tipo "BadBunnyVEVO" -> ya se quitó VEVO, pero evitamos vacío
  return c;
}

/**
 * Extrae `{ artist, title, album, cleanName }` limpios a partir del título y canal
 * de YouTube para que:
 * 1) El archivo físico sea `Artista - Título.m4a` (o `Título.m4a` si no hay artista).
 * 2) Los átomos MP4 `©nam` (title), `©ART` (artist), `©alb` (album) y `aART`
 *    entren limpios en ISyMusic sin `(Official Video)` ni `- Topic`.
 */
export function parseTrackMetadata(rawTitle, rawChannel, rawAlbum = '') {
  let cleaned = String(rawTitle || 'Sin título')
    .replace(NOISE_PARENS_RE, '')
    .replace(YOUTUBE_ID_BRACKET_RE, '')
    .replace(TRAILING_PIPE_RE, '')
    .replace(FORBIDDEN_FS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) cleaned = 'Pista';

  const channelArtist = cleanChannelName(rawChannel);
  let artist = '';
  let title = cleaned;

  // Detectar separador "Artista - Título" (guion normal, en-dash o em-dash con espacios)
  const splitMatch = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (splitMatch) {
    artist = splitMatch[1].trim();
    title = splitMatch[2].trim();
    // Limpiar ruido residual en el título o artista tras separar
    title = title.replace(NOISE_PARENS_RE, '').replace(/^["'“”]+|["'“”]+$/g, '').trim() || cleaned;
    artist = artist.replace(/\s*-\s*Topic$/i, '').trim();
  } else if (channelArtist) {
    artist = channelArtist;
  }

  // Si el título todavía empieza con "Artista - ", desduplicar
  if (artist && title.toLowerCase().startsWith(`${artist.toLowerCase()} - `)) {
    title = title.slice(artist.length + 3).trim() || title;
  }

  const cleanName = (artist ? `${artist} - ${title}` : title)
    .replace(FORBIDDEN_FS_RE, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 140)
    .trim();

  const album = String(rawAlbum || '')
    .replace(/^Resultados para\s+[“"].+[”"]$/i, '')
    .replace(/^Playlist de YouTube$/i, '')
    .replace(/^Playlist$/i, '')
    .trim();

  return {
    artist,
    title,
    album,
    cleanName: cleanName || 'Pista',
  };
}

export function cleanTrackName(rawTitle, channel) {
  return parseTrackMetadata(rawTitle, channel).cleanName;
}

/**
 * Construye los argumentos `-metadata` de FFmpeg postprocessor (`Metadata+ffmpeg_o:...`)
 * para que yt-dlp / ffmpeg escriba átomos MP4 limpios (`©nam`, `©ART`, `©alb`, `aART`)
 * y borre comentarios/descripciones basura de YouTube.
 */
export function buildFfmpegMetadataArgs({ title = '', artist = '', album = '' } = {}) {
  const args = [];
  if (title) args.push('-metadata', `title=${title}`);
  if (artist) {
    args.push('-metadata', `artist=${artist}`);
    args.push('-metadata', `album_artist=${artist}`);
  }
  if (album) {
    args.push('-metadata', `album=${album}`);
  }
  // Limpiar campos que yt-dlp rellena con la URL o descripción larga del video
  args.push('-metadata', 'comment=', '-metadata', 'description=', '-metadata', 'synopsis=');
  return args;
}

/**
 * Ejecuta tareas asíncronas sobre `items` con un límite de concurrencia (`concurrency`),
 * respetando cancelación vía `shouldStop()`.
 */
export async function runWithConcurrency(items, concurrency, workerFn, shouldStop = () => false) {
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, items.length || 1));
  let cursor = 0;

  async function worker() {
    while (!shouldStop()) {
      const idx = cursor++;
      if (idx >= items.length) break;
      await workerFn(items[idx], idx);
    }
  }

  const pool = Array.from({ length: limit }, () => worker());
  await Promise.all(pool);
}

/**
 * Normaliza texto para búsqueda rápida sin tildes ni mayúsculas.
 */
export function normalizeSearchText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Filtra las entradas de una playlist por modo `onlyMusic` y término de búsqueda
 * (buscando en título limpio, título original, artista, canal y álbum).
 */
export function filterPlaylistEntries(entries = [], { onlyMusic = false, query = '' } = {}) {
  const q = normalizeSearchText(query);
  return (entries || []).filter((e) => {
    if (!e) return false;
    if (onlyMusic && e.kind?.label !== 'music') return false;
    if (!q) return true;
    const haystack = normalizeSearchText(
      [e.cleanName, e.cleanTitle, e.title, e.cleanArtist, e.channel, e.cleanAlbum]
        .filter(Boolean)
        .join(' '),
    );
    return haystack.includes(q);
  });
}

function escapeCsvField(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (/[",]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Genera el contenido TXT de las pistas seleccionadas (incluye cabecera comentada
 * y líneas `Artista - Título | URL` o solo URLs limpias).
 */
export function formatTracksAsTxt(tracks = [], playlistTitle = 'Playlist') {
  const lines = [
    `# ISyTube · ${String(playlistTitle || 'Playlist').trim()} (${tracks.length} ${tracks.length === 1 ? 'pista' : 'pistas'})`,
  ];
  for (const t of tracks) {
    if (!t) continue;
    const name = (t.cleanName || t.title || 'Pista').trim();
    const url = (t.url || (t.id ? `https://www.youtube.com/watch?v=${t.id}` : '')).trim();
    lines.push(`${name} | ${url}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Genera el contenido CSV RFC-4180 de las pistas seleccionadas con columnas
 * index,title,artist,album,channel,duration,url,id.
 */
export function formatTracksAsCsv(tracks = []) {
  const header = ['index', 'title', 'artist', 'album', 'channel', 'duration', 'url', 'id'];
  const rows = [header.join(',')];
  tracks.forEach((t, i) => {
    if (!t) return;
    const url = (t.url || (t.id ? `https://www.youtube.com/watch?v=${t.id}` : '')).trim();
    const row = [
      t.index ?? i + 1,
      t.cleanTitle || t.cleanName || t.title || '',
      t.cleanArtist || '',
      t.cleanAlbum || '',
      t.channel || '',
      typeof t.duration === 'number' && Number.isFinite(t.duration) ? Math.round(t.duration) : '',
      url,
      t.id || '',
    ].map(escapeCsvField);
    rows.push(row.join(','));
  });
  return rows.join('\n') + '\n';
}

/**
 * Construye un nombre de archivo seguro para la exportación CSV o TXT.
 */
export function buildExportFilename(playlistTitle = 'Playlist', ext = 'txt') {
  const cleanExt = String(ext || 'txt').replace(/^\.+/, '').toLowerCase();
  const base = String(playlistTitle || 'Playlist')
    .replace(FORBIDDEN_FS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Playlist';
  return `${base} - seleccion.${cleanExt}`;
}
