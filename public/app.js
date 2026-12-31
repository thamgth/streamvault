const tokenMeta = document.querySelector('meta[name="streamvault-token"]');
const CSRF_TOKEN = tokenMeta ? tokenMeta.getAttribute('content') : '';

const HISTORY_KEY = 'streamvault_history_v1';
const THEME_KEY = 'streamvault_theme_v1';

const state = {
  mode: 'auto',
  currentResult: null,
  filter: 'all',
  sort: 'quality',
  search: '',
  engines: null,
  jobs: new Map(),
  downloadsDir: './downloads',
  settings: {
    downloadsDir: '',
    defaultDownloadsDir: '',
    askBeforeDownload: false,
    presets: []
  },
  pendingDownloadTrack: null
};

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatSpeed(bps) {
  const f = formatBytes(bps);
  return f ? `${f}/s` : null;
}

function toast(message, kind = 'ok') {
  const stack = document.getElementById('toast-stack');
  const item = el('div', { className: `toast ${kind}`, text: message });
  stack.appendChild(item);
  setTimeout(() => item.remove(), 3600);
}

async function copyText(text, okMsg = 'Copié dans le presse-papiers !') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(okMsg, 'ok');
  }
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.method && !['GET', 'HEAD'].includes(options.method.toUpperCase())) {
    headers['X-StreamVault-Token'] = CSRF_TOKEN;
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
  }
  const resp = await fetch(url, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Erreur HTTP ${resp.status}`);
  }
  return data;
}

function safeHttpUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// Theme (defaults to warm Ciao Kombucha cream light theme)
function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const initial = saved === 'dark' || saved === 'light' ? saved : 'light';
  document.documentElement.setAttribute('data-theme', initial);
  document.getElementById('theme-toggle').addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(THEME_KEY, next);
  });
}

// Tabs
function switchTab(tabName) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.view').forEach((sec) => {
    const active = sec.id === `view-${tabName}`;
    sec.hidden = !active;
    sec.classList.toggle('active', active);
  });
  if (tabName === 'history') renderHistory();
  if (tabName === 'tools') refreshStatus(false);
}

// Modals
function openModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.hidden = false;
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = true;
  if (id === 'preview-modal') {
    const video = document.getElementById('preview-video');
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

function initModals() {
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal('preview-modal');
      closeModal('cli-modal');
      closeModal('saveas-modal');
    }
  });
}

// Engine status
async function refreshStatus(force = false) {
  try {
    const data = await apiFetch(`/api/status${force ? '?refresh=1' : ''}`);
    state.engines = data.engines;
    state.downloadsDir = data.downloadsDir || './downloads';
    if (data.settings) applySettingsState(data.settings);
    document.getElementById('downloads-dir-label').textContent = `Dossier local : ${state.downloadsDir}`;

    const ytPill = document.getElementById('pill-ytdlp');
    ytPill.className = `pill ${data.engines.ytdlp.available ? 'pill-ok' : 'pill-muted'}`;
    ytPill.textContent = '';
    ytPill.appendChild(el('span', { className: 'dot' }));
    ytPill.appendChild(document.createTextNode(data.engines.ytdlp.available ? 'yt-dlp' : 'yt-dlp'));
    ytPill.title = data.engines.ytdlp.available
      ? `yt-dlp ${data.engines.ytdlp.version || ''} (${data.engines.ytdlp.location})`
      : 'Non installé (optionnel)';

    const ffPill = document.getElementById('pill-ffmpeg');
    ffPill.className = `pill ${data.engines.ffmpeg.available ? 'pill-ok' : 'pill-muted'}`;
    ffPill.textContent = '';
    ffPill.appendChild(el('span', { className: 'dot' }));
    ffPill.appendChild(document.createTextNode('ffmpeg'));
    ffPill.title = data.engines.ffmpeg.available
      ? `${data.engines.ffmpeg.version || 'ffmpeg'} (${data.engines.ffmpeg.location})`
      : 'Non installé (optionnel)';

    renderEngineTable(data.engines);
  } catch (err) {
    toast(`Impossible de vérifier les moteurs : ${err.message}`, 'err');
  }
}

function renderEngineTable(engines) {
  const container = document.getElementById('engine-table');
  container.textContent = '';

  const rows = [
    {
      name: 'Node.js (HTML5 / HLS / DASH)',
      ok: true,
      detail: `${engines.node.version} · prêt`
    },
    {
      name: 'yt-dlp (1 000+ sites vidéo)',
      ok: engines.ytdlp.available,
      detail: engines.ytdlp.available
        ? `${engines.ytdlp.version || 'installé'} (${engines.ytdlp.location})`
        : 'Non détecté — lancez install-engines.bat'
    },
    {
      name: 'ffmpeg (fusion & remux MP4 / MP3)',
      ok: engines.ffmpeg.available,
      detail: engines.ffmpeg.available
        ? `${engines.ffmpeg.version || 'installé'} (${engines.ffmpeg.location})`
        : 'Non détecté — lancez install-engines.bat'
    }
  ];

  for (const r of rows) {
    container.appendChild(
      el('div', { className: 'engine-row' }, [
        el('strong', { text: r.name }),
        el('span', { className: `badge ${r.ok ? 'badge-ok' : 'badge-neutral'}`, text: r.detail })
      ])
    );
  }
}

// History
function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveToHistory(result) {
  const list = loadHistory().filter((item) => item.url !== result.url);
  list.unshift({
    url: result.url,
    title: result.title,
    domain: result.domain,
    trackCount: result.tracks.length,
    extractionMethod: result.extractionMethod,
    date: Date.now()
  });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 40)));
}

function renderHistory() {
  const listEl = document.getElementById('history-list');
  const emptyEl = document.getElementById('history-empty');
  const items = loadHistory();
  listEl.textContent = '';
  emptyEl.hidden = items.length > 0;

  for (const item of items) {
    const d = new Date(item.date);
    const formattedDate = d.toLocaleString('fr-FR', {
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
    listEl.appendChild(
      el('div', { className: 'history-card' }, [
        el('div', { className: 'history-info' }, [
          el('div', { className: 'job-title', text: item.title || item.url }),
          el('div', { className: 'job-meta' }, [
            el('span', { text: item.domain || '' }),
            el('span', { text: `${item.trackCount} piste(s)` }),
            el('span', { text: item.extractionMethod || '' }),
            el('span', { text: formattedDate })
          ])
        ]),
        el('div', { className: 'job-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: 'Analyser',
            onClick: () => {
              document.getElementById('url-input').value = item.url;
              updateClearButton();
              switchTab('extractor');
              runAnalysis(item.url);
            }
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Supprimer',
            onClick: () => {
              const filtered = loadHistory().filter((x) => x.url !== item.url);
              localStorage.setItem(HISTORY_KEY, JSON.stringify(filtered));
              renderHistory();
            }
          })
        ])
      ])
    );
  }
}

// Analysis
function setLoading(isLoading) {
  const btn = document.getElementById('analyze-btn');
  const spinner = btn.querySelector('.spinner');
  const label = btn.querySelector('.btn-label');
  btn.disabled = isLoading;
  spinner.hidden = !isLoading;
  label.textContent = isLoading ? 'Analyse…' : 'Analyser';
  const arrow = btn.querySelector('.btn-arrow');
  if (arrow) arrow.hidden = isLoading;
  document.getElementById('analyze-loading').hidden = !isLoading;
}

function updateClearButton() {
  const val = document.getElementById('url-input').value;
  document.getElementById('clear-btn').hidden = !val;
}

async function runAnalysis(rawUrl) {
  const url = String(rawUrl || '').trim();
  const errorBox = document.getElementById('analyze-error');
  const resultsSec = document.getElementById('results-section');
  errorBox.hidden = true;
  errorBox.textContent = '';

  if (!url) {
    errorBox.textContent = 'Veuillez saisir une URL commençant par http:// ou https://.';
    errorBox.hidden = false;
    return;
  }

  const referer = document.getElementById('referer-input').value.trim();
  setLoading(true);
  resultsSec.hidden = true;

  try {
    const result = await apiFetch('/api/analyze', {
      method: 'POST',
      body: JSON.stringify({
        url,
        mode: state.mode,
        referer: referer || undefined
      })
    });
    state.currentResult = result;
    state.filter = 'all';
    state.search = '';
    document.getElementById('track-search').value = '';
    saveToHistory(result);
    renderResults(result);
    resultsSec.hidden = false;
  } catch (err) {
    errorBox.textContent = err.message || 'Impossible d’analyser cette URL.';
    errorBox.hidden = false;
  } finally {
    setLoading(false);
  }
}

function renderResults(result) {
  // Thumbnail
  const thumb = document.getElementById('summary-thumb');
  const fallback = document.getElementById('summary-thumb-fallback');
  const safeThumb = result.thumbnail ? safeHttpUrl(result.thumbnail) : null;
  if (safeThumb) {
    thumb.src = safeThumb;
    thumb.hidden = false;
    fallback.hidden = true;
    thumb.onerror = () => {
      thumb.hidden = true;
      fallback.hidden = false;
    };
  } else {
    thumb.hidden = true;
    fallback.hidden = false;
  }

  // Badges
  const badges = document.getElementById('summary-badges');
  badges.textContent = '';
  badges.appendChild(el('span', { className: 'badge badge-accent', text: result.extractionMethod || 'Analyse' }));
  badges.appendChild(el('span', { className: 'badge badge-neutral', text: `${result.tracks.length} piste(s)` }));
  if (result.durationFormatted) {
    badges.appendChild(el('span', { className: 'badge badge-neutral mono', text: result.durationFormatted }));
  }
  if (result.uploader) {
    badges.appendChild(el('span', { className: 'badge badge-neutral', text: result.uploader }));
  }
  if (result.hasDrm) {
    badges.appendChild(el('span', { className: 'badge badge-err', text: 'DRM détecté' }));
  }

  document.getElementById('summary-title').textContent = result.title || result.domain || 'Sans titre';
  const desc = document.getElementById('summary-desc');
  desc.textContent = result.description || '';
  desc.hidden = !result.description;

  const link = document.getElementById('summary-url');
  const safeFinal = safeHttpUrl(result.finalUrl || result.url);
  link.href = safeFinal || '#';
  link.textContent = result.finalUrl || result.url;

  // Quick best button
  const quickBest = document.getElementById('quick-best-btn');
  const bestDownloadable = result.tracks.find((t) => !t.drmProtected && !t.encrypted && t.downloadMethod !== 'blocked');
  if (bestDownloadable) {
    quickBest.hidden = false;
    quickBest.onclick = () => startTrackDownload(bestDownloadable);
  } else {
    quickBest.hidden = true;
  }

  // Warnings
  const warnBox = document.getElementById('warnings-container');
  warnBox.textContent = '';
  for (const w of result.warnings || []) {
    const cls = w.level === 'error' ? 'alert-error' : (w.level === 'warning' ? 'alert-warning' : 'alert-info');
    warnBox.appendChild(el('div', { className: `alert ${cls}`, text: w.message }));
  }

  // Filter chips reset
  document.querySelectorAll('#filter-tabs .filter-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.filter === state.filter);
  });

  // Embeds
  const embedsCard = document.getElementById('embeds-card');
  const embedsList = document.getElementById('embeds-list');
  embedsList.textContent = '';
  if (Array.isArray(result.embeds) && result.embeds.length > 0) {
    embedsCard.hidden = false;
    for (const emb of result.embeds) {
      embedsList.appendChild(
        el('div', { className: 'embed-row' }, [
          el('span', { className: 'badge badge-accent', text: emb.platform }),
          el('span', { className: 'embed-url', text: emb.url, title: emb.url }),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Analyser ce lecteur',
            onClick: () => {
              document.getElementById('url-input').value = emb.url;
              updateClearButton();
              runAnalysis(emb.url);
            }
          })
        ])
      );
    }
  } else {
    embedsCard.hidden = true;
  }

  renderTracks();
}

function getFilteredTracks() {
  const result = state.currentResult;
  if (!result) return [];
  let tracks = [...result.tracks];

  if (state.filter !== 'all') {
    tracks = tracks.filter((t) => {
      if (state.filter === 'stream') return t.protocol === 'hls' || t.protocol === 'dash' || t.category === 'stream';
      return t.category === state.filter;
    });
  }

  const q = state.search.trim().toLowerCase();
  if (q) {
    tracks = tracks.filter((t) =>
      [t.qualityLabel, t.ext, t.codecLabel, t.source, t.language, t.protocol, t.url]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }

  if (state.sort === 'size') {
    tracks.sort((a, b) => (b.filesize || 0) - (a.filesize || 0));
  } else if (state.sort === 'format') {
    tracks.sort((a, b) => String(a.ext || '').localeCompare(String(b.ext || '')));
  }
  return tracks;
}

function categoryLabel(cat) {
  return {
    muxed: 'Vidéo + Audio',
    video: 'Vidéo seule',
    audio: 'Audio',
    stream: 'Flux',
    subtitle: 'Sous-titres'
  }[cat] || cat;
}

function canPreviewInBrowser(track) {
  if (track.drmProtected || track.encrypted) return false;
  if (track.protocol !== 'direct') return false;
  if (track.category === 'subtitle') return false;
  const ext = String(track.ext || '').toLowerCase();
  return ['mp4', 'webm', 'ogv', 'ogg', 'mov', 'm4v', 'mp3', 'm4a', 'wav', 'opus'].includes(ext);
}

function renderTracks() {
  const listEl = document.getElementById('tracks-list');
  const emptyEl = document.getElementById('empty-tracks');
  const tracks = getFilteredTracks();
  listEl.textContent = '';

  if (!state.currentResult || state.currentResult.tracks.length === 0) {
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = tracks.length > 0;
  if (tracks.length === 0) {
    listEl.appendChild(
      el('div', { className: 'empty-state' }, [
        el('p', { text: 'Aucune piste ne correspond à ce filtre.' })
      ])
    );
    return;
  }

  for (const track of tracks) {
    const blocked = track.drmProtected || track.encrypted || track.downloadMethod === 'blocked';
    const formatClass = blocked ? 'blocked' : (track.category === 'audio' ? 'audio' : (track.category === 'subtitle' ? 'subtitle' : ''));
    const cardClass = `track-card${track.isRecommended ? ' recommended' : ''}${track.isPreset && track.category === 'muxed' ? ' preset-muxed' : ''}`;

    const catBadgeClass = track.category === 'muxed'
      ? 'badge-ok'
      : (track.category === 'audio' ? 'badge-audio' : 'badge-neutral');

    const titleRow = el('div', { className: 'track-title-row' }, [
      el('span', { className: 'track-quality', text: track.qualityLabel || track.ext?.toUpperCase() || 'Piste' }),
      track.isRecommended ? el('span', { className: 'badge badge-accent', text: '★ Meilleure' }) : null,
      el('span', { className: `badge ${catBadgeClass}`, text: categoryLabel(track.category) }),
      blocked
        ? el('span', {
          className: 'badge badge-err',
          text: track.drmProtected ? `DRM (${(track.drmSystems || []).join(', ') || 'protégé'})` : 'Chiffré'
        })
        : null,
      track.isLive ? el('span', { className: 'badge badge-warn', text: 'EN DIRECT' }) : null
    ]);

    const metaParts = [];
    if (track.width && track.height) metaParts.push(`${track.width}×${track.height}`);
    if (track.fps) metaParts.push(`${track.fps} fps`);
    if (track.codecLabel) metaParts.push(track.codecLabel);
    if (track.bitrateKbps) metaParts.push(`${track.bitrateKbps} kbps`);
    if (track.filesize) metaParts.push(formatBytes(track.filesize));
    if (track.durationFormatted) metaParts.push(track.durationFormatted);
    if (track.language) metaParts.push(`Langue: ${track.language}`);
    if (track.source) metaParts.push(track.source);

    const actions = [];
    if (!blocked) {
      const dlLabel = track.downloadMethod === 'ytdlp'
        ? (state.engines?.ytdlp?.available
          ? (track.canMergeWithBestAudio ? 'Télécharger (+ audio)' : 'Télécharger')
          : 'Requiert yt-dlp')
        : (track.protocol === 'hls' ? 'Télécharger HLS' : 'Télécharger');

      const needsYtdlp = track.downloadMethod === 'ytdlp' && !state.engines?.ytdlp?.available;

      actions.push(
        el('button', {
          type: 'button',
          className: `btn ${needsYtdlp ? 'btn-secondary' : 'btn-primary'} btn-sm`,
          text: dlLabel,
          disabled: needsYtdlp,
          onClick: () => startTrackDownload(track)
        })
      );

      if (track.protocol === 'direct' && track.downloadMethod !== 'ytdlp') {
        const proxyParams = new URLSearchParams({
          url: track.url,
          filename: `${state.currentResult?.title || 'video'}.${track.ext || 'mp4'}`
        });
        if (state.currentResult?.finalUrl) proxyParams.set('referer', state.currentResult.finalUrl);
        actions.push(
          el('a', {
            className: 'btn btn-secondary btn-sm',
            href: `/api/proxy-download?${proxyParams.toString()}`,
            text: 'Navigateur'
          })
        );
      }

      if (canPreviewInBrowser(track)) {
        actions.push(
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Aperçu',
            onClick: () => openPreview(track)
          })
        );
      }
    }

    actions.push(
      el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        text: 'Lien',
        title: 'Copier l’URL directe',
        onClick: () => copyText(track.url, 'URL de la piste copiée !')
      })
    );

    if (track.commands && Object.keys(track.commands).length > 0 && !blocked) {
      actions.push(
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'CLI',
          title: 'Commandes curl / ffmpeg / yt-dlp',
          onClick: () => openCliModal(track)
        })
      );
    }

    listEl.appendChild(
      el('div', { className: cardClass, style: `animation-delay: ${Math.min(tracks.indexOf(track) * 25, 220)}ms` }, [
        el('div', { className: 'track-main' }, [
          el('div', { className: `format-box ${formatClass}`, text: track.ext || track.protocol || 'BIN' }),
          el('div', { className: 'track-info' }, [
            titleRow,
            el('div', { className: 'track-meta-row' }, metaParts.map((m) => el('span', { text: m })))
          ])
        ]),
        el('div', { className: 'track-actions' }, actions)
      ])
    );
  }
}

function shortDirLabel(fullPath) {
  if (!fullPath) return './downloads';
  const sep = fullPath.includes('\\') ? '\\' : '/';
  const parts = fullPath.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts.length > 2 ? `…${sep}${parts.slice(-2).join(sep)}` : fullPath;
}

function applySettingsState(settings) {
  state.settings = settings;
  state.downloadsDir = settings.downloadsDir || state.downloadsDir;
  document.getElementById('downloads-dir-label').textContent = `Dossier actif : ${state.downloadsDir}`;
  document.getElementById('extractor-dest-label').textContent = shortDirLabel(state.downloadsDir);
  document.getElementById('extractor-dest-btn').title = `Dossier de téléchargement : ${state.downloadsDir}`;

  const destInput = document.getElementById('dest-path-input');
  if (destInput && document.activeElement !== destInput) {
    destInput.value = state.downloadsDir;
  }
  const askToggle = document.getElementById('ask-before-download');
  if (askToggle) askToggle.checked = Boolean(settings.askBeforeDownload);

  renderPresetsInto('dest-presets', settings.presets || [], state.downloadsDir, async (p) => {
    await saveSettings({ downloadsDir: p.path }, `Dossier défini : ${p.label}`);
  });
}

function renderPresetsInto(containerId, presets, activeDir, onSelect) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.textContent = '';
  const norm = (s) => String(s || '').replace(/[\\/]+$/, '').toLowerCase();
  for (const p of presets) {
    container.appendChild(
      el('button', {
        type: 'button',
        className: `preset-chip${norm(p.path) === norm(activeDir) ? ' active' : ''}`,
        text: p.label,
        title: p.path,
        onClick: () => onSelect(p)
      })
    );
  }
}

async function saveSettings(patch, successMsg = 'Préférences enregistrées !') {
  try {
    const updated = await apiFetch('/api/settings', {
      method: 'POST',
      body: JSON.stringify(patch)
    });
    applySettingsState(updated);
    if (successMsg) toast(successMsg, 'ok');
    return updated;
  } catch (err) {
    toast(err.message, 'err');
    return null;
  }
}

async function pickFolderViaDialog(initialDir) {
  try {
    const res = await apiFetch('/api/pick-folder', {
      method: 'POST',
      body: JSON.stringify({ initialDir })
    });
    return res.selected || null;
  } catch (err) {
    toast(err.message, 'err');
    return null;
  }
}

function openSaveAsModal(track) {
  const result = state.currentResult;
  const baseTitle = result?.title || 'video';
  const qualitySuffix = track.height && !track.isPreset ? ` - ${track.height}p` : (track.height ? ` - ${track.height}p` : '');
  const defaultFilename = `${baseTitle}${qualitySuffix}.${track.ext || 'mp4'}`.replace(/[<>:"/\\|?*]+/g, ' ');

  state.pendingDownloadTrack = track;
  document.getElementById('saveas-filename').value = defaultFilename;
  const dirInput = document.getElementById('saveas-dir');
  dirInput.value = state.downloadsDir;
  document.getElementById('saveas-remember').checked = true;

  renderPresetsInto('saveas-presets', state.settings.presets || [], dirInput.value, (p) => {
    dirInput.value = p.path;
    renderPresetsInto('saveas-presets', state.settings.presets || [], p.path, (p2) => {
      dirInput.value = p2.path;
    });
  });
  openModal('saveas-modal');
}

async function startTrackDownload(track, overrides = null) {
  if (!overrides && state.settings.askBeforeDownload) {
    openSaveAsModal(track);
    return;
  }

  const result = state.currentResult;
  const method = track.downloadMethod === 'ytdlp'
    ? 'ytdlp'
    : (track.protocol === 'hls' ? 'hls' : 'direct');

  const baseTitle = result?.title || 'video';
  const qualitySuffix = track.height ? ` - ${track.height}p` : '';
  const referer = document.getElementById('referer-input').value.trim() || result?.finalUrl || undefined;
  const filename = overrides?.filename || `${baseTitle}${qualitySuffix}.${track.ext || 'mp4'}`;
  const targetDir = overrides?.targetDir || state.downloadsDir || undefined;

  try {
    await apiFetch('/api/downloads', {
      method: 'POST',
      body: JSON.stringify({
        url: track.url,
        pageUrl: track.pageUrl || result?.finalUrl || result?.url,
        title: `${baseTitle}${qualitySuffix}`,
        filename,
        method,
        formatId: track.isPreset ? track.formatId : (track.canMergeWithBestAudio ? `${track.formatId}+bestaudio[ext=m4a]/${track.formatId}+bestaudio/best` : track.formatId),
        audioOnly: Boolean(track.audioOnly),
        ext: track.ext || 'mp4',
        referer,
        targetDir,
        drmProtected: Boolean(track.drmProtected || track.encrypted)
      })
    });
    toast('Téléchargement ajouté à la file !', 'ok');
    switchTab('downloads');
  } catch (err) {
    toast(err.message, 'err');
  }
}

function openPreview(track) {
  const video = document.getElementById('preview-video');
  const title = document.getElementById('preview-title');
  const note = document.getElementById('preview-note');
  const params = new URLSearchParams({ url: track.url, inline: '1' });
  if (state.currentResult?.finalUrl) params.set('referer', state.currentResult.finalUrl);

  title.textContent = `${state.currentResult?.title || 'Aperçu'} · ${track.qualityLabel || ''}`;
  note.textContent = 'Lecture relayée localement via StreamVault pour éviter les blocages CORS.';
  video.src = `/api/proxy-download?${params.toString()}`;
  openModal('preview-modal');
  video.play().catch(() => {});
}

function openLocalPreview(job) {
  const video = document.getElementById('preview-video');
  const title = document.getElementById('preview-title');
  const note = document.getElementById('preview-note');
  title.textContent = job.filename;
  note.textContent = 'Lecture depuis votre dossier local de téléchargements.';
  video.src = `/api/downloads/${encodeURIComponent(job.id)}/file?inline=1`;
  openModal('preview-modal');
  video.play().catch(() => {});
}

function openCliModal(track) {
  const body = document.getElementById('cli-modal-body');
  body.textContent = '';
  document.getElementById('cli-title').textContent = `Commandes CLI · ${track.qualityLabel || track.ext}`;

  for (const [tool, cmd] of Object.entries(track.commands || {})) {
    body.appendChild(
      el('div', { className: 'cli-block' }, [
        el('div', { className: 'cli-block-header' }, [
          el('span', { text: tool }),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Copier',
            onClick: () => copyText(cmd, `Commande ${tool} copiée !`)
          })
        ]),
        el('pre', { className: 'cli-code', text: cmd })
      ])
    );
  }
  openModal('cli-modal');
}

// Downloads & SSE
function statusLabel(status) {
  return {
    queued: 'En attente',
    downloading: 'Téléchargement…',
    merging: 'Fusion / conversion…',
    completed: 'Terminé',
    cancelled: 'Annulé',
    error: 'Erreur'
  }[status] || status;
}

function statusBadgeClass(status) {
  if (status === 'completed') return 'badge-ok';
  if (status === 'error' || status === 'cancelled') return 'badge-err';
  return 'badge-accent';
}

function renderDownloads() {
  const listEl = document.getElementById('downloads-list');
  const emptyEl = document.getElementById('downloads-empty');
  const badge = document.getElementById('active-badge');

  const jobs = [...state.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  const activeCount = jobs.filter((j) => ['queued', 'downloading', 'merging'].includes(j.status)).length;
  badge.hidden = activeCount === 0;
  badge.textContent = String(activeCount);

  listEl.textContent = '';
  emptyEl.hidden = jobs.length > 0;

  for (const job of jobs) {
    const isActive = ['queued', 'downloading', 'merging'].includes(job.status);
    const meta = [];
    if (job.totalBytes) {
      meta.push(`${formatBytes(job.downloadedBytes || 0) || '0 o'} / ${formatBytes(job.totalBytes)}`);
    } else if (job.downloadedBytes) {
      meta.push(formatBytes(job.downloadedBytes));
    }
    if (job.segmentsTotal > 0) meta.push(`Segments ${job.segmentsDone}/${job.segmentsTotal}`);
    if (isActive && job.speedBps) meta.push(formatSpeed(job.speedBps));
    if (isActive && job.eta) meta.push(`ETA ${job.eta}`);
    if (job.method) meta.push(job.method.toUpperCase());

    const actions = [];
    if (isActive) {
      actions.push(
        el('button', {
          type: 'button',
          className: 'btn btn-danger btn-sm',
          text: 'Annuler',
          onClick: async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            btn.textContent = 'Annulation…';
            try {
              const resp = await apiFetch(`/api/downloads/${encodeURIComponent(job.id)}/cancel`, { method: 'POST' });
              if (resp.job) {
                state.jobs.set(resp.job.id, resp.job);
                renderDownloads();
              }
              toast('Téléchargement annulé.', 'ok');
            } catch (err) {
              btn.disabled = false;
              btn.textContent = 'Annuler';
              toast(err.message, 'err');
            }
          }
        })
      );
    } else if (job.status === 'completed') {
      actions.push(
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: 'Lire',
          onClick: () => openLocalPreview(job)
        }),
        el('a', {
          className: 'btn btn-secondary btn-sm',
          href: `/api/downloads/${encodeURIComponent(job.id)}/file`,
          text: 'Enregistrer'
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          text: 'Dossier',
          onClick: () => apiFetch(`/api/downloads/${encodeURIComponent(job.id)}/reveal`, { method: 'POST' }).catch((e) => toast(e.message, 'err'))
        })
      );
    }

    if (!isActive) {
      actions.push(
        el('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          text: 'Retirer',
          onClick: async () => {
            try {
              await apiFetch(`/api/downloads/${encodeURIComponent(job.id)}`, { method: 'DELETE' });
            } catch (err) {
              toast(err.message, 'err');
            }
          }
        })
      );
    }

    const fillClass = `progress-fill${job.status === 'completed' ? ' done' : (job.status === 'error' || job.status === 'cancelled' ? ' error' : ' animated')}`;

    listEl.appendChild(
      el('div', { className: 'job-card' }, [
        el('div', { className: 'job-top' }, [
          el('div', {}, [
            el('div', { className: 'job-title', text: job.filename || job.title }),
            el('div', { className: 'job-meta' }, [
              el('span', { className: `badge ${statusBadgeClass(job.status)}`, text: statusLabel(job.status) }),
              el('span', { className: 'mono', text: `${Math.round(job.progress || 0)}%` }),
              ...meta.map((m) => el('span', { text: m }))
            ])
          ]),
          el('div', { className: 'job-actions' }, actions)
        ]),
        el('div', { className: 'progress-track' }, [
          el('div', { className: fillClass, style: `width: ${Math.max(0, Math.min(100, job.progress || 0))}%` })
        ]),
        job.error ? el('div', { className: 'job-error', text: job.error }) : null
      ])
    );
  }
}

function initDownloadsStream() {
  const es = new EventSource('/api/downloads/events');
  es.addEventListener('snapshot', (e) => {
    const jobs = JSON.parse(e.data || '[]');
    state.jobs.clear();
    for (const j of jobs) state.jobs.set(j.id, j);
    renderDownloads();
  });
  es.addEventListener('job', (e) => {
    const job = JSON.parse(e.data);
    state.jobs.set(job.id, job);
    renderDownloads();
  });
  es.addEventListener('deleted', (e) => {
    const { id } = JSON.parse(e.data);
    state.jobs.delete(id);
    renderDownloads();
  });
}

// Bookmarklet
function initBookmarklet() {
  const origin = window.location.origin;
  const code = `javascript:(function(){window.open(${JSON.stringify(`${origin}/?url=`)}+encodeURIComponent(location.href),'_blank');})();`;
  const link = document.getElementById('bookmarklet-link');
  link.href = code;
  link.addEventListener('click', (e) => {
    e.preventDefault();
    toast('Glissez ce bouton dans votre barre de favoris (ou utilisez « Copier le code »).', 'ok');
  });
  document.getElementById('copy-bookmarklet-btn').addEventListener('click', () => {
    copyText(code, 'Code du bookmarklet copié !');
  });
}

// Wire everything
function init() {
  initTheme();
  initModals();
  initBookmarklet();
  refreshStatus(false);
  initDownloadsStream();

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  const urlInput = document.getElementById('url-input');
  urlInput.addEventListener('input', updateClearButton);

  document.getElementById('clear-btn').addEventListener('click', () => {
    urlInput.value = '';
    updateClearButton();
    urlInput.focus();
  });

  document.getElementById('paste-btn').addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        urlInput.value = text.trim();
        updateClearButton();
        urlInput.focus();
      }
    } catch {
      toast('Presse-papiers inaccessible : utilisez Ctrl+V.', 'err');
    }
  });

  document.getElementById('analyze-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runAnalysis(urlInput.value);
  });

  document.getElementById('rescan-btn').addEventListener('click', () => {
    if (state.currentResult?.url) runAnalysis(state.currentResult.url);
  });

  document.querySelectorAll('.mode-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.mode = chip.dataset.mode;
      document.querySelectorAll('.mode-chip').forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  document.getElementById('advanced-toggle').addEventListener('click', () => {
    const drawer = document.getElementById('advanced-drawer');
    drawer.hidden = !drawer.hidden;
  });

  document.querySelectorAll('#filter-tabs .filter-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.filter = chip.dataset.filter;
      document.querySelectorAll('#filter-tabs .filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderTracks();
    });
  });

  document.getElementById('track-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderTracks();
  });

  document.getElementById('track-sort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderTracks();
  });

  document.getElementById('extractor-dest-btn').addEventListener('click', () => {
    switchTab('downloads');
  });

  document.getElementById('dest-browse-btn').addEventListener('click', async () => {
    const selected = await pickFolderViaDialog(document.getElementById('dest-path-input').value);
    if (selected) {
      document.getElementById('dest-path-input').value = selected;
      await saveSettings({ downloadsDir: selected }, 'Dossier de téléchargement mis à jour !');
    }
  });

  document.getElementById('dest-save-btn').addEventListener('click', async () => {
    const val = document.getElementById('dest-path-input').value.trim();
    if (!val) return;
    await saveSettings({ downloadsDir: val }, 'Dossier de téléchargement mis à jour !');
  });

  document.getElementById('dest-reset-btn').addEventListener('click', async () => {
    await saveSettings({ resetDownloadsDir: true }, 'Dossier par défaut restauré.');
  });

  document.getElementById('ask-before-download').addEventListener('change', async (e) => {
    await saveSettings(
      { askBeforeDownload: e.target.checked },
      e.target.checked ? 'Mode « Enregistrer sous… » activé.' : 'Téléchargement direct dans le dossier choisi.'
    );
  });

  document.getElementById('saveas-browse-btn').addEventListener('click', async () => {
    const selected = await pickFolderViaDialog(document.getElementById('saveas-dir').value);
    if (selected) {
      document.getElementById('saveas-dir').value = selected;
    }
  });

  document.getElementById('saveas-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const track = state.pendingDownloadTrack;
    if (!track) return;
    const filename = document.getElementById('saveas-filename').value.trim();
    const targetDir = document.getElementById('saveas-dir').value.trim();
    const remember = document.getElementById('saveas-remember').checked;

    if (remember && targetDir) {
      await saveSettings({ downloadsDir: targetDir }, '');
    }
    closeModal('saveas-modal');
    state.pendingDownloadTrack = null;
    await startTrackDownload(track, { filename, targetDir });
  });

  document.getElementById('open-folder-btn').addEventListener('click', () => {
    apiFetch('/api/open-downloads-folder', { method: 'POST' }).catch((err) => toast(err.message, 'err'));
  });

  document.getElementById('clear-history-btn').addEventListener('click', () => {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory();
    toast('Historique effacé.', 'ok');
  });

  document.getElementById('refresh-engines-btn').addEventListener('click', async () => {
    await refreshStatus(true);
    toast('État des moteurs actualisé.', 'ok');
  });

  // Auto-fill from ?url=... (bookmarklet support)
  const params = new URLSearchParams(window.location.search);
  const prefill = params.get('url');
  if (prefill && safeHttpUrl(prefill)) {
    urlInput.value = prefill;
    updateClearButton();
    runAnalysis(prefill);
  }
}

init();
