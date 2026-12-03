import { DEFAULT_API_BASE } from './config.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const SERVER_KEY = 'isytube.apiBase';

function initialApiBase() {
  const saved = (localStorage.getItem(SERVER_KEY) || '').trim().replace(/\/+$/, '');
  if (saved) return saved;
  if (location.hostname.endsWith('.github.io')) {
    return (DEFAULT_API_BASE || '').trim().replace(/\/+$/, '');
  }
  return '';
}

const state = {
  tab: 'youtube',
  mode: 'link',
  apiBase: initialApiBase(),
  serverOnline: false,
  oauth: { configured: false, connected: false, redirectUri: '' },
  playlists: [],
  current: null,       // { title, kind, total, entries }
  onlyMusic: false,
  selected: new Set(),
  jobId: null,
  eventSource: null,
  downloads: [],
};

function apiUrl(p) {
  return `${state.apiBase}${p}`;
}

function isStaticHost() {
  return location.hostname.endsWith('.github.io');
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
  const res = await fetch(apiUrl(path), {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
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
  const serverInput = $('#serverUrlInput');
  if (serverInput) serverInput.value = state.apiBase;

  if (isStaticHost() && !state.apiBase) {
    state.serverOnline = false;
    $('#remoteBanner').hidden = false;
    renderServerState();
    renderAccountState();
    return;
  }

  try {
    const h = await api('/api/health');
    state.serverOnline = true;
    $('#remoteBanner').hidden = true;
    state.oauth = { ...h.oauth, redirectUri: h.redirectUri };
    renderServerState();
    renderAccountState();
    if (state.mode === 'mine') renderMinePanel();
  } catch (err) {
    state.serverOnline = false;
    if (isStaticHost()) $('#remoteBanner').hidden = false;
    renderServerState();
    showToast(`Servidor sin conexión: ${err.message}`, 'err');
  }
}

function renderServerState() {
  const pill = $('#serverStatusPill');
  const txt = $('#serverStatusText');
  if (state.serverOnline) {
    pill.textContent = 'En línea';
    pill.className = 'status-pill ok';
    txt.textContent = state.apiBase ? `Conectado a ${state.apiBase}` : `Mismo origen (${location.origin})`;
  } else if (isStaticHost() && !state.apiBase) {
    pill.textContent = 'Sin configurar';
    pill.className = 'status-pill';
    txt.textContent = 'Ingresa la URL de tu servidor ISyTube (por ejemplo Tailscale HTTPS).';
  } else {
    pill.textContent = 'Sin conexión';
    pill.className = 'status-pill';
    txt.textContent = `No responde ${state.apiBase || location.origin}`;
  }
}

function renderAccountState() {
  const { configured, connected, redirectUri } = state.oauth;
  $('#redirectUriCode').textContent = redirectUri || `${location.origin}/api/oauth/callback`;
  $('#oauthDot').hidden = !connected;

  const pill = $('#oauthStatusPill');
  if (connected) {
    pill.textContent = 'Conectado';
    pill.className = 'status-pill ok';
    $('#oauthStatusText').textContent = 'Tu cuenta de Google está lista para leer playlists privadas y Me gusta.';
    $('#oauthConnectedBar').hidden = false;
    $('#oauthConnectBar').hidden = true;
  } else if (configured) {
    pill.textContent = 'Listo para conectar';
    pill.className = 'status-pill';
    $('#oauthStatusText').textContent = 'Credenciales guardadas. Pulsa Conectar con Google para autorizar.';
    $('#oauthConnectedBar').hidden = true;
    $('#oauthConnectBar').hidden = false;
  } else {
    pill.textContent = 'Opcional';
    pill.className = 'status-pill';
    $('#oauthStatusText').textContent = 'No configurado. Puedes descargar cualquier playlist pública sin cuenta.';
    $('#oauthConnectedBar').hidden = true;
    $('#oauthConnectBar').hidden = true;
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

$('#goAccountBtn').addEventListener('click', () => setTab('account'));
$('#openMineBtn').addEventListener('click', () => { setTab('youtube'); setMode('mine'); });
$('#refreshPlaylistsBtn').addEventListener('click', loadUserPlaylists);

$('#playlistsGrid').addEventListener('click', (ev) => {
  const card = ev.target.closest('.pl-card');
  if (!card) return;
  openOAuthPlaylist(card.dataset.plId, card.dataset.plTitle);
});

$('#copyRedirectBtn').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#redirectUriCode').textContent);
    showToast('URI de redirección copiado', 'ok');
  } catch {}
});

$('#oauthJsonFile').addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    const rawJson = await file.text();
    await api('/api/oauth/config', { method: 'POST', body: JSON.stringify({ rawJson }) });
    showToast('Credenciales importadas. Ahora pulsa Conectar con Google.', 'ok');
    await refreshHealth();
  } catch (err) {
    showToast(err.message, 'err');
  }
  ev.target.value = '';
});

$('#oauthManualForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/oauth/config', {
      method: 'POST',
      body: JSON.stringify({
        clientId: $('#clientIdInput').value.trim(),
        clientSecret: $('#clientSecretInput').value.trim(),
      }),
    });
    $('#clientSecretInput').value = '';
    showToast('Credenciales guardadas.', 'ok');
    await refreshHealth();
  } catch (err) {
    showToast(err.message, 'err');
  }
});

$('#connectGoogleBtn').addEventListener('click', async () => {
  try {
    const returnTo = `${location.origin}${location.pathname}`;
    const { authUrl } = await api(`/api/oauth/start?returnTo=${encodeURIComponent(returnTo)}`);
    location.href = authUrl;
  } catch (err) {
    showToast(err.message, 'err');
  }
});

$('#bannerConfigBtn').addEventListener('click', () => setTab('account'));

$('#serverForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const val = $('#serverUrlInput').value.trim().replace(/\/+$/, '');
  state.apiBase = val;
  if (val) localStorage.setItem(SERVER_KEY, val);
  else localStorage.removeItem(SERVER_KEY);
  await refreshHealth();
  await loadDownloadsBadge();
  if (state.serverOnline) showToast('Servidor ISyTube conectado.', 'ok');
});

$('#resetServerBtn').addEventListener('click', async () => {
  state.apiBase = '';
  localStorage.removeItem(SERVER_KEY);
  $('#serverUrlInput').value = '';
  await refreshHealth();
});

$('#disconnectOAuthBtn').addEventListener('click', async () => {
  try {
    await api('/api/oauth/disconnect', { method: 'POST' });
    state.playlists = [];
    showToast('Cuenta de Google desconectada.', 'ok');
    await refreshHealth();
  } catch (err) {
    showToast(err.message, 'err');
  }
});

// Boot
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

const params = new URLSearchParams(location.search);
if (params.get('oauth') === 'ok') {
  history.replaceState({}, '', location.pathname);
  showToast('Cuenta de Google conectada. Ya puedes abrir Mis Playlists.', 'ok');
  setMode('mine');
} else if (params.get('oauth') === 'error') {
  const msg = params.get('msg') || 'Error en autenticación con Google';
  history.replaceState({}, '', location.pathname);
  showToast(msg, 'err');
}

refreshHealth();
loadDownloadsBadge();
