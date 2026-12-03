import { DEFAULT_API_BASE } from './config.js';
import { BUILD } from './build-info.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const API_BASE = location.hostname.endsWith('.github.io')
  ? (DEFAULT_API_BASE || '').trim().replace(/\/+$/, '')
  : '';

const SESSION_KEY = 'isytube.ytSession';

const state = {
  tab: 'youtube',
  mode: 'link',
  ytSession: localStorage.getItem(SESSION_KEY) || '',
  oauth: { configured: false, connected: false },
  playlists: [],
  current: null,       // { title, kind, total, entries }
  onlyMusic: false,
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
  if (!state.onlyMusic) return state.current.entries;
  return state.current.entries.filter((e) => e.kind?.label === 'music');
}

function loadPlaylistIntoView(info, autoOnlyMusic = false) {
  state.current = info;
  state.onlyMusic = autoOnlyMusic;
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
  $('#plKind').textContent = state.current.kind === 'search' ? 'BÚSQUEDA' : state.current.kind === 'video' ? 'PISTA' : 'PLAYLIST';
  $('#plTitle').textContent = state.current.title;
  $('#plCount').textContent = `${entries.length} ${entries.length === 1 ? 'pista' : 'pistas'}`;
  $('#plSelectedBadge').textContent = `${state.selected.size} seleccionadas`;
  $('#onlyMusicBtn').setAttribute('aria-pressed', String(state.onlyMusic));

  const list = $('#tracksList');
  list.innerHTML = entries.map((e) => {
    const sel = state.selected.has(e.id);
    const dur = fmtDur(e.duration);
    return `
      <div class="track-row ${sel ? 'selected' : ''} ${e.available ? '' : 'unavailable'}" data-id="${esc(e.id)}">
        <div class="check"><svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7"/></svg></div>
        ${e.thumbnail ? `<img class="thumb" src="${esc(e.thumbnail)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
        <div class="track-tx">
          <b>${esc(e.cleanName || e.title)}</b>
          <span>${esc(e.channel || 'YouTube')}${e.available ? '' : ' · No disponible'}</span>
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

// ---------------------------------------------------------------------------
// Descarga por lotes con SSE
// ---------------------------------------------------------------------------

async function startDownload() {
  if (!state.current || !state.selected.size) return;
  const tracks = filteredEntries().filter((e) => state.selected.has(e.id) && e.available);
  if (!tracks.length) return;

  try {
    const { jobId } = await api('/api/jobs', {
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
    $('#jobStage').textContent = 'INICIANDO…';
    $('#jobTrack').textContent = tracks[0].cleanName || tracks[0].title;
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    if (state.eventSource) state.eventSource.close();
    const es = new EventSource(apiUrl(`/api/jobs/${jobId}/events`));
    state.eventSource = es;

    es.addEventListener('progress', (ev) => {
      const d = JSON.parse(ev.data);
      const overall = ((d.index - 1) + (d.percent / 100)) / d.total * 100;
      $('#jobBar').style.width = `${Math.max(4, Math.min(100, overall)).toFixed(1)}%`;
      $('#jobCounter').textContent = `${d.index} / ${d.total}`;
      $('#jobStage').textContent = d.stage.toUpperCase();
      $('#jobTrack').textContent = d.title;
    });

    es.addEventListener('track_done', (ev) => {
      const d = JSON.parse(ev.data);
      const entry = state.current?.entries.find((x) => x.id === d.trackId);
      if (entry) entry.downloaded = true;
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
