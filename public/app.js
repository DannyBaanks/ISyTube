import { DEFAULT_API_BASE } from './config.js';
import { BUILD } from './build-info.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const API_BASE = location.hostname.endsWith('.github.io')
  ? (DEFAULT_API_BASE || '').trim().replace(/\/+$/, '')
  : '';

const SESSION_KEY = 'isytube.ytSession';
const SOUND_ALERT_KEY = 'isytube.soundAlert';
const PUSH_ALERT_KEY = 'isytube.pushAlert';

const state = {
  tab: 'youtube',
  mode: 'link',
  ytSession: localStorage.getItem(SESSION_KEY) || '',
  oauth: { configured: false, connected: false },
  playlists: [],
  current: null,       // { title, kind, total, entries }
  onlyMusic: false,
  filterQuery: '',
  soundAlert: localStorage.getItem(SOUND_ALERT_KEY) !== 'false',
  pushAlert: localStorage.getItem(PUSH_ALERT_KEY) === 'true',
  selected: new Set(),
  jobId: null,
  eventSource: null,
  downloads: [],
};

function apiUrl(p) {
  return `${API_BASE}${p}`;
}

function showToast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, 5000);
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.ytSession) headers['X-YT-Session'] = state.ytSession;
  const res = await fetch(apiUrl(path), { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function fmtDur(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeSearchText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

// ---------------------------------------------------------------------------
// Alerta sonora (Web Audio API) + Notificación Push al terminar la cola
// ---------------------------------------------------------------------------

let audioCtx = null;

function unlockAudioContext() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch {
    return null;
  }
}

function playCompletionChime() {
  if (!state.soundAlert) return;
  try {
    const ctx = unlockAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Acorde ascendente cálido estilo ISyMusic (C5 -> E5 -> G5 -> C6)
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === notes.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.085);

      gain.gain.setValueAtTime(0.0001, now + i * 0.085);
      gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.085 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.085 + 0.42);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.085);
      osc.stop(now + i * 0.085 + 0.44);
    });
  } catch {}
}

async function triggerCompletionNotification(okCount, playlistTitle) {
  if (!state.pushAlert || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const title = 'ISyTube · Descarga completada';
  const body = `${okCount} ${okCount === 1 ? 'pista lista' : 'pistas listas'} en M4A (${playlistTitle || 'Playlist'}) para ISyMusic.`;
  const options = {
    body,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: 'isytube-job-complete',
    renotify: true,
  };

  try {
    if (swReg && typeof swReg.showNotification === 'function') {
      await swReg.showNotification(title, options);
      return;
    }
  } catch {}

  try {
    new Notification(title, options);
  } catch {}
}

function renderAlertToggles() {
  const soundBtn = $('#soundAlertToggleBtn');
  const pushBtn = $('#pushAlertToggleBtn');
  if (soundBtn) {
    soundBtn.setAttribute('aria-pressed', String(state.soundAlert));
    soundBtn.textContent = state.soundAlert ? '🔔 Sonido: Sí' : '🔕 Sonido: No';
  }
  if (pushBtn) {
    const granted = 'Notification' in window && Notification.permission === 'granted';
    const active = Boolean(state.pushAlert && granted);
    pushBtn.setAttribute('aria-pressed', String(active));
    pushBtn.textContent = active ? '📲 Push: Activo' : '📲 Avisar por Push';
  }
}

// ---------------------------------------------------------------------------
// Navegación
// ---------------------------------------------------------------------------

function setTab(tab) {
  state.tab = tab;
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  ['youtube', 'downloads', 'account'].forEach((t) => {
    $(`#tab-${t}`).hidden = t !== tab;
  });
  if (tab === 'downloads') loadDownloads();
  if (tab === 'account') refreshHealth();
  updateDock();
}

function setMode(mode) {
  state.mode = mode;
  $$('.pill[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#mode-link').hidden = mode !== 'link';
  $('#mode-mine').hidden = mode !== 'mine';
  if (mode === 'mine') renderMinePanel();
}

// ---------------------------------------------------------------------------
// Estado OAuth y Mis Playlists
// ---------------------------------------------------------------------------

async function refreshHealth() {
  try {
    const h = await api('/api/health');
    state.oauth = { ...h.oauth, redirectUri: h.redirectUri };
    renderAccountState();
    if (state.mode === 'mine') renderMinePanel();
  } catch (err) {
    showToast(`No se pudo conectar con el servidor: ${err.message}`, 'err');
  }
}

function renderAccountState() {
  const { connected } = state.oauth;
  $('#oauthDot').hidden = !connected;

  if (connected) {
    $('#oauthTitle').textContent = 'YouTube conectado';
    $('#oauthStatusText').textContent = 'Tu cuenta de Google está conectada. Ya puedes explorar tus playlists privadas y Me gusta.';
    $('#oauthConnectedBar').hidden = false;
    $('#oauthConnectBar').hidden = true;
  } else {
    $('#oauthTitle').textContent = 'Conecta tu cuenta de YouTube';
    $('#oauthStatusText').textContent = 'Inicia sesión con Google para traer tus playlists privadas, Me gusta de YouTube Music y Videos que me gustan. Solo pedimos permiso de lectura.';
    $('#oauthConnectedBar').hidden = true;
    $('#oauthConnectBar').hidden = false;
  }
}

async function renderMinePanel() {
  const connected = state.oauth.connected;
  $('#mineDisconnected').hidden = connected;
  $('#mineConnected').hidden = !connected;
  if (connected && !state.playlists.length) {
    await loadUserPlaylists();
  }
}

async function loadUserPlaylists() {
  const grid = $('#playlistsGrid');
  grid.innerHTML = '<div class="sub">Cargando tus playlists…</div>';
  try {
    const { playlists } = await api('/api/oauth/playlists');
    state.playlists = playlists;
    grid.innerHTML = playlists.map((p) => `
      <button type="button" class="pl-card" data-pl-id="${esc(p.id)}" data-pl-title="${esc(p.title)}">
        <b>${esc(p.title)}</b>
        <span>${p.itemCount !== null ? `${p.itemCount} pistas` : 'Colección personal'} · ${esc(p.privacy)}</span>
      </button>
    `).join('');
  } catch (err) {
    grid.innerHTML = '';
    showToast(err.message, 'err');
  }
}

async function openOAuthPlaylist(id, title) {
  showToast(`Cargando “${title}”…`);
  try {
    const info = await api(`/api/oauth/playlists/${encodeURIComponent(id)}?title=${encodeURIComponent(title)}`);
    loadPlaylistIntoView(info, id === 'LL');
    showToast(`${info.title}: ${info.entries.length} pistas cargadas`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  }
}

// ---------------------------------------------------------------------------
// Playlist cargada y selección
// ---------------------------------------------------------------------------

function filteredEntries() {
  if (!state.current) return [];
  const q = normalizeSearchText(state.filterQuery);
  return state.current.entries.filter((e) => {
    if (state.onlyMusic && e.kind?.label !== 'music') return false;
    if (!q) return true;
    const haystack = normalizeSearchText(
      [e.cleanName, e.cleanTitle, e.title, e.cleanArtist, e.channel, e.cleanAlbum]
        .filter(Boolean)
        .join(' '),
    );
    return haystack.includes(q);
  });
}

function loadPlaylistIntoView(info, autoOnlyMusic = false) {
  state.current = info;
  state.onlyMusic = autoOnlyMusic;
  state.filterQuery = '';
  const filterInput = $('#trackFilterInput');
  if (filterInput) filterInput.value = '';
  const clearBtn = $('#clearFilterBtn');
  if (clearBtn) clearBtn.hidden = true;
  state.selected.clear();
  if (info.kind === 'video' && info.entries[0]?.available) {
    state.selected.add(info.entries[0].id);
  }
  $('#emptyChamber').hidden = true;
  $('#playlistView').hidden = false;
  renderPlaylist();
}

function renderPlaylist() {
  if (!state.current) return;
  const entries = filteredEntries();
  const totalEntries = state.current.entries.length;
  const hasFilter = Boolean(state.filterQuery.trim() || state.onlyMusic);
  $('#plKind').textContent = state.current.kind === 'search' ? 'BÚSQUEDA' : state.current.kind === 'video' ? 'PISTA' : 'PLAYLIST';
  $('#plTitle').textContent = state.current.title;
  $('#plCount').textContent = hasFilter && entries.length !== totalEntries
    ? `${entries.length} de ${totalEntries} pistas`
    : `${entries.length} ${entries.length === 1 ? 'pista' : 'pistas'}`;
  $('#plSelectedBadge').textContent = `${state.selected.size} seleccionadas`;
  $('#onlyMusicBtn').setAttribute('aria-pressed', String(state.onlyMusic));
  const clearBtn = $('#clearFilterBtn');
  if (clearBtn) clearBtn.hidden = !state.filterQuery.length;

  const emptyFilterBox = $('#tracksFilterEmpty');
  if (emptyFilterBox) {
    emptyFilterBox.hidden = entries.length > 0;
    const emptyTx = $('#tracksFilterEmptyText');
    if (emptyTx && !entries.length) {
      emptyTx.textContent = state.filterQuery.trim()
        ? `No hay pistas que coincidan con “${state.filterQuery.trim()}”.`
        : 'No hay pistas clasificadas como música con el filtro actual.';
    }
  }

  const list = $('#tracksList');
  list.innerHTML = entries.map((e) => {
    const sel = state.selected.has(e.id);
    const dur = fmtDur(e.duration);
    const primaryTitle = e.cleanName || e.title;
    const subParts = [];
    if (e.cleanArtist && e.cleanAlbum) {
      subParts.push(`${e.cleanArtist} · ${e.cleanAlbum}`);
    } else {
      subParts.push(e.cleanArtist || e.channel || 'YouTube');
    }
    if (!e.available) subParts.push('No disponible');
    return `
      <div class="track-row ${sel ? 'selected' : ''} ${e.available ? '' : 'unavailable'}" data-id="${esc(e.id)}">
        <div class="check"><svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7"/></svg></div>
        ${e.thumbnail ? `<img class="thumb" src="${esc(e.thumbnail)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
        <div class="track-tx">
          <b>${esc(primaryTitle)}</b>
          <span>${esc(subParts.join(' · '))}</span>
        </div>
        <div class="track-right">
          ${e.downloaded ? '<span class="tag-done">Listo</span>' : ''}
          ${dur ? `<span class="dur">${dur}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');

  updateDock();
}

function updateDock() {
  const show = state.tab === 'youtube' && state.selected.size > 0 && !state.jobId;
  $('#actionDock').hidden = !show;
  $('#dockCount').textContent = `${state.selected.size} ${state.selected.size === 1 ? 'seleccionada' : 'seleccionadas'}`;
}

function escapeCsvField(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function getTracksForExport() {
  if (!state.current) return { tracks: [], isSelection: false };
  if (state.selected.size > 0) {
    return {
      tracks: state.current.entries.filter((e) => state.selected.has(e.id)),
      isSelection: true,
    };
  }
  return {
    tracks: filteredEntries(),
    isSelection: false,
  };
}

function exportSelectedTracks(format = 'txt') {
  if (!state.current) return;
  const { tracks, isSelection } = getTracksForExport();
  if (!tracks.length) {
    showToast('Selecciona o filtra al menos una pista para exportar.', 'err');
    return;
  }

  const playlistTitle = state.current.title || 'Playlist';
  const safeBase = playlistTitle
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'Playlist';
  const suffix = isSelection ? 'seleccion' : 'lista';

  let content = '';
  let mime = 'text/plain;charset=utf-8';
  let ext = 'txt';

  if (format === 'csv') {
    ext = 'csv';
    mime = 'text/csv;charset=utf-8';
    const header = ['index', 'title', 'artist', 'album', 'channel', 'duration', 'url', 'id'];
    const rows = [header.join(',')];
    tracks.forEach((t, i) => {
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
    // BOM UTF-8 para que Excel/Numbers en iOS/macOS abran tildes correctamente
    content = '\uFEFF' + rows.join('\n') + '\n';
  } else {
    const lines = [
      `# ISyTube · ${playlistTitle} (${tracks.length} ${tracks.length === 1 ? 'pista' : 'pistas'})`,
    ];
    for (const t of tracks) {
      const name = (t.cleanName || t.title || 'Pista').trim();
      const url = (t.url || (t.id ? `https://www.youtube.com/watch?v=${t.id}` : '')).trim();
      lines.push(`${name} | ${url}`);
    }
    content = lines.join('\n') + '\n';
  }

  const filename = `${safeBase} - ${suffix}.${ext}`;
  const blob = new Blob([content], { type: mime });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);

  showToast(
    `Exportadas ${tracks.length} ${tracks.length === 1 ? 'pista' : 'pistas'} en ${ext.toUpperCase()} (${filename}).`,
    'ok',
  );
}

// ---------------------------------------------------------------------------
// Descarga por lotes con SSE
// ---------------------------------------------------------------------------

async function startDownload() {
  if (!state.current || !state.selected.size) return;
  // Descargar todas las pistas seleccionadas de la playlist actual (incluso si hay un filtro escrito)
  const tracks = state.current.entries.filter((e) => state.selected.has(e.id) && e.available);
  if (!tracks.length) return;

  if (state.soundAlert) unlockAudioContext();

  try {
    const { jobId, concurrency } = await api('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({ playlistTitle: state.current.title, tracks }),
    });
    state.jobId = jobId;
    updateDock();

    const card = $('#jobCard');
    card.hidden = false;
    $('#jobEq').classList.add('anim');
    $('#jobRunningActions').hidden = false;
    $('#jobDoneActions').hidden = true;
    $('#jobFailedList').hidden = true;
    $('#jobBar').style.width = '4%';
    $('#jobCounter').textContent = `0 / ${tracks.length}`;
    $('#jobStage').textContent = concurrency > 1 ? `INICIANDO (${concurrency} EN PARALELO)…` : 'INICIANDO…';
    $('#jobTrack').textContent = tracks[0].cleanName || tracks[0].title;
    $('#jobSub').textContent = concurrency > 1
      ? `M4A · ${concurrency} pistas simultáneas · portada 1:1 · átomos ©nam/©ART/©alb para ISyMusic`
      : 'M4A · portada 1:1 · átomos ©nam/©ART/©alb para ISyMusic';
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    if (state.eventSource) state.eventSource.close();
    const es = new EventSource(apiUrl(`/api/jobs/${jobId}/events`));
    state.eventSource = es;

    es.addEventListener('progress', (ev) => {
      const d = JSON.parse(ev.data);
      const overall = typeof d.overallPercent === 'number'
        ? d.overallPercent
        : (((d.index - 1) + (d.percent / 100)) / d.total * 100);
      $('#jobBar').style.width = `${Math.max(4, Math.min(100, overall)).toFixed(1)}%`;
      const doneSoFar = (d.completed ?? 0) + (d.failed ?? 0);
      $('#jobCounter').textContent = `${doneSoFar} / ${d.total}`;
      const parallelTag = d.activeWorkers > 1 ? ` (${d.activeWorkers}×)` : '';
      $('#jobStage').textContent = `${d.stage.toUpperCase()}${parallelTag}`;
      $('#jobTrack').textContent = d.title;
    });

    es.addEventListener('track_done', (ev) => {
      const d = JSON.parse(ev.data);
      const entry = state.current?.entries.find((x) => x.id === d.trackId);
      if (entry) entry.downloaded = true;
      if (typeof d.overallPercent === 'number') {
        $('#jobBar').style.width = `${Math.max(4, Math.min(100, d.overallPercent)).toFixed(1)}%`;
      }
      $('#jobCounter').textContent = `${(d.completed ?? 0) + (d.failed ?? 0)} / ${d.total}`;
      renderPlaylist();
      loadDownloadsBadge();
    });

    const onFinish = (ev, cancelled = false) => {
      const d = JSON.parse(ev.data);
      es.close();
      state.eventSource = null;
      state.jobId = null;
      $('#jobEq').classList.remove('anim');
      $('#jobRunningActions').hidden = true;
      $('#jobBar').style.width = cancelled ? $('#jobBar').style.width : '100%';

      const okCount = d.completed?.length || 0;
      const failCount = d.failed?.length || 0;

      $('#jobStage').textContent = cancelled ? 'CANCELADO' : 'COMPLETADO';
      $('#jobTrack').textContent = okCount
        ? `${okCount} ${okCount === 1 ? 'canción lista' : 'canciones listas'} en M4A`
        : 'No se completaron descargas';

      if (okCount > 0) {
        $('#jobDoneActions').hidden = false;
        const zipBtn = $('#downloadZipBtn');
        if (okCount === 1) {
          zipBtn.href = apiUrl(`/api/downloads/${encodeURIComponent(d.completed[0].fileName)}`);
          $('#downloadZipLabel').textContent = 'Guardar M4A';
        } else {
          zipBtn.href = apiUrl(`/api/jobs/${d.jobId}/zip`);
          $('#downloadZipLabel').textContent = `Descargar ZIP (${okCount} canciones)`;
        }

        if (!cancelled) {
          playCompletionChime();
          triggerCompletionNotification(okCount, state.current?.title);
          showToast(
            `¡Cola completada! ${okCount} ${okCount === 1 ? 'pista lista' : 'pistas listas'} en M4A.`,
            'ok',
          );
        }
      }

      if (failCount > 0) {
        const fl = $('#jobFailedList');
        fl.hidden = false;
        fl.innerHTML = `Fallaron ${failCount}: ${d.failed.map((f) => esc(f.title)).join(', ')}`;
      }
      loadDownloadsBadge();
      updateDock();
    };

    es.addEventListener('done', (ev) => onFinish(ev, false));
    es.addEventListener('cancelled', (ev) => onFinish(ev, true));
  } catch (err) {
    showToast(err.message, 'err');
  }
}

// ---------------------------------------------------------------------------
// Descargas guardadas
// ---------------------------------------------------------------------------

async function loadDownloadsBadge() {
  try {
    const { files } = await api('/api/downloads');
    state.downloads = files;
    const badge = $('#dlBadge');
    badge.textContent = files.length;
    badge.hidden = files.length === 0;
  } catch {}
}

async function loadDownloads() {
  try {
    const { files } = await api('/api/downloads');
    state.downloads = files;
    const badge = $('#dlBadge');
    badge.textContent = files.length;
    badge.hidden = files.length === 0;
    $('#dlSummary').textContent = `${files.length} ${files.length === 1 ? 'archivo' : 'archivos'} M4A en el servidor`;
    $('#downloadsEmpty').hidden = files.length > 0;

    $('#downloadsList').innerHTML = files.map((f) => `
      <div class="track-row" style="cursor:default">
        <div class="track-tx">
          <b>${esc(f.name.replace(/\.m4a$/i, ''))}</b>
          <span>${fmtSize(f.size)} · M4A</span>
        </div>
        <div class="track-right">
          <a class="icon-btn" href="${apiUrl(`/api/downloads/${encodeURIComponent(f.name)}`)}" download aria-label="Guardar">
            <svg viewBox="0 0 24 24"><path d="M12 4v11m0 0-4-4m4 4 4-4M4 19h16"/></svg>
          </a>
          <button type="button" class="icon-btn danger" data-del="${esc(f.name)}" aria-label="Borrar">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>
          </button>
        </div>
      </div>
    `).join('');
  } catch (err) {
    showToast(err.message, 'err');
  }
}

// ---------------------------------------------------------------------------
// Eventos DOM
// ---------------------------------------------------------------------------

$$('.rail-btn').forEach((btn) => btn.addEventListener('click', () => setTab(btn.dataset.tab)));
$$('.pill[data-mode]').forEach((btn) => btn.addEventListener('click', () => setMode(btn.dataset.mode)));

$('#resolveForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#queryInput').value.trim();
  if (!q) return;
  const btn = $('#resolveBtn');
  btn.disabled = true;
  btn.textContent = 'Cargando…';
  try {
    const info = await api('/api/resolve', { method: 'POST', body: JSON.stringify({ query: q }) });
    loadPlaylistIntoView(info, false);
    showToast(`Cargado: ${info.title} (${info.entries.length} pistas)`, 'ok');
  } catch (err) {
    showToast(err.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Cargar';
  }
});

$('#pasteBtn').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      $('#queryInput').value = text.trim();
      $('#resolveForm').requestSubmit();
      return;
    }
  } catch {}
  $('#queryInput').focus();
});

$('#onlyMusicBtn').addEventListener('click', () => {
  state.onlyMusic = !state.onlyMusic;
  renderPlaylist();
});

$('#trackFilterInput')?.addEventListener('input', (e) => {
  state.filterQuery = e.target.value;
  renderPlaylist();
});

function clearTrackFilter() {
  state.filterQuery = '';
  const input = $('#trackFilterInput');
  if (input) {
    input.value = '';
    input.focus();
  }
  if (state.onlyMusic && filteredEntries().length === 0) {
    state.onlyMusic = false;
  }
  renderPlaylist();
}

$('#clearFilterBtn')?.addEventListener('click', clearTrackFilter);
$('#resetTrackFilterBtn')?.addEventListener('click', clearTrackFilter);

$('#soundAlertToggleBtn')?.addEventListener('click', () => {
  state.soundAlert = !state.soundAlert;
  localStorage.setItem(SOUND_ALERT_KEY, String(state.soundAlert));
  renderAlertToggles();
  if (state.soundAlert) {
    playCompletionChime();
    showToast('Alerta sonora activada al completar la cola.', 'ok');
  } else {
    showToast('Alerta sonora desactivada.');
  }
});

$('#pushAlertToggleBtn')?.addEventListener('click', async () => {
  if (!('Notification' in window)) {
    showToast('Tu navegador no soporta notificaciones push.', 'err');
    return;
  }
  if (state.pushAlert && Notification.permission === 'granted') {
    state.pushAlert = false;
    localStorage.setItem(PUSH_ALERT_KEY, 'false');
    renderAlertToggles();
    showToast('Notificación al terminar desactivada.');
    return;
  }
  try {
    const perm = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    if (perm === 'granted') {
      state.pushAlert = true;
      localStorage.setItem(PUSH_ALERT_KEY, 'true');
      renderAlertToggles();
      showToast('Te enviaremos una notificación cuando termine la cola.', 'ok');
    } else {
      state.pushAlert = false;
      localStorage.setItem(PUSH_ALERT_KEY, 'false');
      renderAlertToggles();
      showToast('Permiso de notificaciones denegado en el navegador.', 'err');
    }
  } catch (err) {
    showToast(`No se pudo activar notificaciones: ${err.message}`, 'err');
  }
});

$('#selectAllNewBtn').addEventListener('click', () => {
  for (const e of filteredEntries()) {
    if (e.available && !e.downloaded) state.selected.add(e.id);
  }
  renderPlaylist();
});

$('#clearSelBtn').addEventListener('click', () => {
  state.selected.clear();
  renderPlaylist();
});

$('#exportTxtBtn')?.addEventListener('click', () => exportSelectedTracks('txt'));
$('#exportCsvBtn')?.addEventListener('click', () => exportSelectedTracks('csv'));
$('#dockExportTxtBtn')?.addEventListener('click', () => exportSelectedTracks('txt'));
$('#dockExportCsvBtn')?.addEventListener('click', () => exportSelectedTracks('csv'));

$('#tracksList').addEventListener('click', (ev) => {
  const row = ev.target.closest('.track-row');
  if (!row || row.classList.contains('unavailable')) return;
  const id = row.dataset.id;
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.add(id);
  renderPlaylist();
});

$('#startDownloadBtn').addEventListener('click', startDownload);

$('#cancelJobBtn').addEventListener('click', async () => {
  if (!state.jobId) return;
  await api(`/api/jobs/${state.jobId}/cancel`, { method: 'POST' }).catch(() => {});
});

$('#openDownloadsTabBtn').addEventListener('click', () => setTab('downloads'));
$('#refreshDlBtn').addEventListener('click', loadDownloads);

$('#downloadsList').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-del]');
  if (!btn) return;
  const name = btn.dataset.del;
  try {
    await api(`/api/downloads/${encodeURIComponent(name)}`, { method: 'DELETE' });
    loadDownloads();
  } catch (err) {
    showToast(err.message, 'err');
  }
});

async function startYouTubeLogin() {
  try {
    const returnTo = `${location.origin}${location.pathname}`;
    const { authUrl } = await api(`/api/oauth/start?returnTo=${encodeURIComponent(returnTo)}`);
    location.href = authUrl;
  } catch (err) {
    showToast(err.message, 'err');
  }
}

$('#mineConnectBtn').addEventListener('click', startYouTubeLogin);
$('#connectGoogleBtn').addEventListener('click', startYouTubeLogin);
$('#openMineBtn').addEventListener('click', () => { setTab('youtube'); setMode('mine'); });
$('#refreshPlaylistsBtn').addEventListener('click', loadUserPlaylists);

$('#playlistsGrid').addEventListener('click', (ev) => {
  const card = ev.target.closest('.pl-card');
  if (!card) return;
  openOAuthPlaylist(card.dataset.plId, card.dataset.plTitle);
});

$('#disconnectOAuthBtn').addEventListener('click', async () => {
  try {
    await api('/api/oauth/disconnect', { method: 'POST' });
    state.ytSession = '';
    localStorage.removeItem(SESSION_KEY);
    state.playlists = [];
    showToast('Cuenta de YouTube desconectada.', 'ok');
    await refreshHealth();
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// ---------------------------------------------------------------------------
// Actualización de build (estilo ISyMusic: build.json probe + recarga limpia)
// ---------------------------------------------------------------------------

let swReg = null;
let lastProbeAt = 0;

function renderBuildInfo(remote = null) {
  const txt = $('#buildVersionText');
  const pill = $('#buildStatusPill');
  const applyBtn = $('#applyUpdateBtn');
  const banner = $('#updateBanner');
  if (!txt || !pill) return;

  const hasUpdate = Boolean(remote && remote.short && remote.short !== BUILD.short);
  if (hasUpdate) {
    txt.textContent = `Instalada v${BUILD.version} (${BUILD.short}) · Nueva build disponible: ${remote.short}`;
    pill.textContent = 'Nueva build';
    pill.className = 'status-pill ok';
    applyBtn.hidden = false;
    banner.hidden = false;
    $('#updateBannerTitle').textContent = `Nueva versión de ISyTube (${remote.short})`;
    $('#updateBannerSub').textContent = `Actualizando desde ${BUILD.short}`;
  } else {
    txt.textContent = `v${BUILD.version} · build ${BUILD.short}`;
    pill.textContent = 'Al día';
    pill.className = 'status-pill';
    applyBtn.hidden = true;
    banner.hidden = true;
  }
}

async function checkForUpdate(manual = false) {
  const now = Date.now();
  if (!manual && now - lastProbeAt < 60_000) return;
  lastProbeAt = now;

  const btn = $('#checkUpdateBtn');
  if (manual && btn) {
    btn.disabled = true;
    btn.textContent = 'Buscando…';
  }
  try {
    const res = await fetch(`./build.json?probe=${now}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remote = await res.json();
    renderBuildInfo(remote);
    if (manual) {
      if (remote.short && remote.short !== BUILD.short) {
        showToast(`Nueva build disponible (${remote.short}). Pulsa Actualizar ahora.`, 'ok');
      } else {
        showToast(`Ya tienes la última versión (${BUILD.short}).`, 'ok');
      }
    }
  } catch (err) {
    if (manual) showToast(`No se pudo comprobar actualizaciones: ${err.message}`, 'err');
  } finally {
    if (manual && btn) {
      btn.disabled = false;
      btn.textContent = 'Buscar actualización';
    }
  }
}

async function applyUpdateNow() {
  showToast('Actualizando ISyTube…');
  try {
    if (swReg) {
      await swReg.update().catch(() => {});
      if (swReg.waiting) swReg.waiting.postMessage({ type: 'SKIP_WAITING' });
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {}
  location.reload();
}

$('#checkUpdateBtn')?.addEventListener('click', () => checkForUpdate(true));
$('#applyUpdateBtn')?.addEventListener('click', applyUpdateNow);
$('#applyUpdateBannerBtn')?.addEventListener('click', applyUpdateNow);

// Boot
renderBuildInfo();
renderAlertToggles();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    swReg = reg;
  }).catch(() => {});
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkForUpdate(false);
});
checkForUpdate(false);

const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
if (hashParams.get('oauth') === 'ok' && hashParams.get('session')) {
  state.ytSession = hashParams.get('session');
  localStorage.setItem(SESSION_KEY, state.ytSession);
  history.replaceState({}, '', location.pathname);
  showToast('Cuenta de YouTube conectada. Ya puedes abrir Mis Playlists.', 'ok');
  setMode('mine');
} else if (hashParams.get('oauth') === 'error') {
  const msg = hashParams.get('msg') || 'Error al iniciar sesión con Google';
  history.replaceState({}, '', location.pathname);
  showToast(msg, 'err');
}

refreshHealth();
loadDownloadsBadge();
