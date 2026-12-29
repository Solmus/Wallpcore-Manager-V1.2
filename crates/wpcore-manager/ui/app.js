/* Wallpcore Manager V1.4 — interface (JS puro, sem dependências externas).
   Conversa com o motor Rust via RPC (/rpc) e streaming (/file, /thumb). */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const ic = (name, cls) => window.Icons.svg(name, cls || '');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN = new URLSearchParams(location.search).get('token') || '';
  const CATS = [
    { id: 'images', label: 'Imagens', icon: 'image', cat: 'image' },
    { id: 'videos', label: 'Vídeos', icon: 'video', cat: 'video' },
    { id: 'audio', label: 'Áudio', icon: 'audio', cat: 'audio' },
    { id: 'documents', label: 'Documentos', icon: 'document', cat: 'document' },
    { id: 'apps', label: 'Apps', icon: 'app', cat: 'app' },
  ];
  const CAT_LABEL = { image: 'Imagem', video: 'Vídeo', audio: 'Áudio', document: 'Documento', app: 'Aplicativo', folder: 'Pasta', other: 'Arquivo' };
  const ARCHIVE_EXTS = ['zip', '7z', 'rar', 'tar', 'gz', 'xz', 'bz2', 'tgz', 'txz'];
  const EXT_GROUPS = [
    { id: 'apps', label: 'Apps', icon: 'package', exts: ['deb', 'sh', 'appimage', 'rpm', 'apk', 'flatpak'] },
    { id: 'images', label: 'Imagens', icon: 'image', exts: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp', 'svg', 'tif', 'tiff', 'heic', 'heif', 'ico', 'jxl'] },
    { id: 'videos', label: 'Vídeos', icon: 'video', exts: ['mp4', 'mkv', 'webm', 'avi', 'mov', 'm4v', 'flv', 'wmv', 'mpg', 'mpeg', 'm2ts', '3gp', 'ogv'] },
    { id: 'audio', label: 'Áudio', icon: 'audio', exts: ['mp3', 'aac', 'flac', 'wav', 'ogg', 'opus', 'm4a', 'wma', 'aiff', 'aif', 'alac', 'mid'] },
    { id: 'documents', label: 'Documentos', icon: 'document', exts: ['pdf', 'doc', 'docx', 'odt', 'txt', 'md', 'markdown', 'rtf', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp', 'csv', 'epub', 'mobi', 'azw3', 'djvu', 'cbz', 'cbr', 'html', 'htm', 'json', 'xml', 'log'] },
    { id: 'archives', label: 'Compactados', icon: 'archive', exts: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'xz', 'txz', 'bz2', 'zst', 'iso'] },
  ];
  // Formatos que podem ter miniatura fornecida pelos thumbnailers do GNOME.

  function hiddenExtSet() {
    const raw = (U.settings && U.settings.hiddenExtensions) || [];
    return new Set(raw.map((x) => String(x || '').toLowerCase().replace(/^\./, '')).filter(Boolean));
  }
  function isHiddenExtension(entry) {
    if (!entry || entry.isDir) return false;
    const ex = String(entry.ext || extOf(entry.name) || '').toLowerCase();
    return !!ex && hiddenExtSet().has(ex);
  }
  function canHaveThumb(entry) {
    if (!entry || entry.isDir) return false;
    const ex = String(entry.ext || extOf(entry.name) || '').toLowerCase();
    if (!ex) return false;
    // Pacotes/apps não têm miniatura; os demais formatos usam o cache e os
    // thumbnailers do GNOME (com fallback automático para o ícone).
    return entry.category !== 'app';
  }

  // ------------------------------------------------------------------ PASTAS ADICIONADAS / ABAS
  function normalizeFolderPath(p) { return String(p || '').replace(/\/+$/, '') || '/'; }
  // Pastas adicionadas usadas pelas abas Imagens / Vídeos / Documentos / Apps.
  function categoryRoots() {
    const folders = ((U.settings && U.settings.folders) || []).map(normalizeFolderPath).filter(Boolean);
    const uniq = Array.from(new Set(folders));
    if (uniq.length) return uniq;
    return [normalizeFolderPath(U.dir || U.home || '/')];
  }
  function rootForEntry(entry, roots) {
    const list = roots && roots.length ? roots : categoryRoots();
    const tagged = entry && entry._root ? normalizeFolderPath(entry._root) : '';
    if (tagged && list.includes(tagged)) return tagged;
    const p = String((entry && entry.path) || '');
    let best = '';
    for (const r of list) {
      if (p === r || p.startsWith(r === '/' ? '/' : r + '/')) {
        if (!best || r.length > best.length) best = r;
      }
    }
    return best || list[0];
  }
  function categoryGrouped() { return !!(U.settings && U.settings.categoryGroupByFolder); }
  async function toggleCategoryGrouped() {
    const next = !categoryGrouped();
    try {
      await patchSettings({ categoryGroupByFolder: next }, { silent: true });
      renderContent();
      toast(next ? 'Arquivos separados por pasta adicionada' : 'Todos os arquivos juntos', 'info');
    } catch (e) { toast(e.message || String(e), 'error'); }
  }
  let countsSeq = 0;
  async function refreshCategoryCounts() {
    const seq = ++countsSeq;
    try {
      const r = await rpc('dir.counts', { paths: categoryRoots() });
      if (seq !== countsSeq) return;
      U.counts = r.counts || {};
      renderTabs();
    } catch (_) {}
  }
  function groupHeaderHtml(root, count) {
    const r = normalizeFolderPath(root);
    const label = ovLabel('folder.' + r, baseName(r) || r);
    return '<div class="cat-group-head" data-group-path="' + esc(r) + '" role="button" title="Clique para abrir a pasta · botão direito para opções">' +
      '<span class="cat-group-icon">' + ovIconHtml('folder.' + r, 'folder') + '</span>' +
      '<span class="cat-group-label">' + esc(label) + '</span>' +
      '<span class="cat-group-path">' + esc(r) + '</span>' +
      '<span class="cat-group-count">' + count + ' item(ns)</span></div>';
  }

  const U = {
    app: null, env: null, settings: null, extraEntries: [], selection: new Set(), rightSections: {},
    view: 'files',            // files | category | apps | trash | network | duplicates | jobs | search
    tab: 'images',
    dir: '', listing: { path: '', parent: null, entries: [], total: 0, usage: null },
    catEntries: [], counts: {}, loading: false, loadSeq: 0,
    stack: [], forwardStack: [], viewedDirs: [], anchor: null, lastIndex: 0, visible: [],
    clipboard: null,
    fileTypeFilter: '',
    trash: [], apps: [], installedApps: [], appScanRoot: '', appsLoading: false,
    peers: [], netStatus: null, netBrowse: null, netSelectedPeer: null,
    dupGroups: [], dupScanned: false, dupLoading: false, dupRoots: [],
    jobs: [], jobsOpen: false,
    transfer: { jobId: null, hideTimer: null },
    probeCache: new Map(), resolutionSortBusy: false,
    preview: { path: '', kind: '', info: null, playing: false, muted: true, volume: 1, speed: 1, time: 0, dur: 0, fs: false, mode: 'vbr', bitrate: 6000, crf: 23, resolution: 'original' },
    slideshow: { on: false, timer: null, order: [], index: 0, mode: 'random', interval: 60 },
    search: { active: false, query: '', root: '', results: [] },
    dropdown: null, modal: null, ctx: null,
    timers: {},
    storage: [], storageSig: null, places: [], home: '/home',
    cloudAccounts: [], cloudInfo: null, cloudBusy: {}, cloudOauth: null,
    showHidden: false,
    leftItemsOpen: true,
    menuHidden: false,
    sidebarSections: {},
    themeIcons: null,
    update: { checking: false, result: null, error: '', download: null, downloadSource: null, retryMode: 'download' },
  };

  // ------------------------------------------------------------------ RPC
  function apiUrl(path, params) {
    const q = new URLSearchParams(params || {});
    q.set('token', TOKEN);
    return path + '?' + q.toString();
  }
  async function rpc(method, params) {
    if (!TOKEN) throw new Error('Interface aberta sem token do bridge local. Execute o Wallpcore Manager.');
    const res = await fetch('/rpc?token=' + encodeURIComponent(TOKEN), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Wpcore-Token': TOKEN },
      body: JSON.stringify({ method, params: params || {} }),
    });
    if (!res.ok) throw new Error('Bridge local respondeu HTTP ' + res.status);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Falha na operação');
    return data.data;
  }
  const fileUrl = (path) => apiUrl('/file', { path });
  const thumbUrl = (path, size) => apiUrl('/thumb', { path, size: size || 320 });
  const themeIconUrl = (name, size) => apiUrl('/theme-icon', { name, size: size || 48 });

  // ------------------------------------------------------------------ formatos
  function humanSize(bytes) {
    let n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
    return n.toFixed(n >= 100 ? 0 : n >= 10 ? 1 : 2).replace('.', ',') + ' ' + units[i];
  }
  function fmtDate(secs) {
    if (!secs) return '—';
    const d = new Date(secs * 1000);
    try { return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); }
    catch (_) { return d.toLocaleString(); }
  }
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec % 60), m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600);
    const mm = String(m).padStart(2, '0'), ss = String(s).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : m + ':' + ss;
  }
  function fmtBitrate(bps) {
    const b = Number(bps) || 0;
    if (b <= 0) return '—';
    if (b >= 1e6) return (b / 1e6).toFixed(2).replace('.', ',') + ' Mbps';
    return Math.round(b / 1000) + ' kbps';
  }
  function baseName(p) { const parts = String(p || '').split('/'); return parts[parts.length - 1] || p; }
  function parentOf(p) { if (!p) return ''; const s = p.replace(/\/+$/, ''); const i = s.lastIndexOf('/'); return i <= 0 ? '/' : s.slice(0, i); }
  function extOf(name) { const n = String(name || ''); const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : ''; }
  function isArchive(entry) { return ARCHIVE_EXTS.includes(entry.ext) || /\.tar\.(gz|xz|bz2)$/i.test(entry.name); }

  // ------------------------------------------------------------------ toasts / status
  function toast(message, type) {
    const host = $('#toastHost');
    if (!host) return;
    const kind = type || 'info';
    const iconName = kind === 'ok' ? 'check' : kind === 'error' ? 'info' : 'info';
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.innerHTML = ic(iconName) + '<span>' + esc(message) + '</span>';
    host.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(0.4rem)'; el.style.transition = 'all .25s'; }, 3600);
    setTimeout(() => el.remove(), 4000);
  }
  let statusFlash = '';
  function setStatusFlash(text) { statusFlash = text || ''; renderStatus(); }
  function renderStatus() {
    const left = $('#statusLeft'), right = $('#statusRight');
    if (!left || !right) return;
    const sel = U.selection.size;
    const st = U.settings || {};
    const items = [];
    if (U.view === 'category') items.push('<span class="status-item">' + ic('filter') + esc(CATS.find((c) => c.id === U.tab)?.label || '') + ' · ' + esc(U.dir) + '</span>');
    else if (U.view === 'files') items.push('<span class="status-item">' + ic('folder') + esc(U.dir) + '</span>');
    else if (U.view === 'trash') items.push('<span class="status-item">' + ic('trash') + 'Lixeira</span>');
    else if (U.view === 'apps') items.push('<span class="status-item">' + ic('app') + 'Apps · instalar / desinstalar</span>');
    else if (U.view === 'network') items.push('<span class="status-item">' + ic('network') + 'Rede local (pares)</span>');
    else if (U.view === 'duplicates') items.push('<span class="status-item">' + ic('copy') + 'Arquivos duplicados</span>');
    else if (U.view === 'jobs') items.push('<span class="status-item">' + ic('convert') + 'Conversões</span>');
    else if (U.view === 'search') items.push('<span class="status-item">' + ic('search') + 'Busca: ' + esc(U.search.query) + '</span>');
    const count = U.view === 'category' ? U.catEntries.length : U.view === 'trash' ? U.trash.length : U.view === 'apps' ? (U.apps.length + U.installedApps.length) : U.view === 'network' ? U.peers.length : U.visible.length;
    const tail = U.view === 'network' ? U.peers.length + ' par(es)' : U.view === 'jobs' ? U.jobs.length + ' tarefa(s)' : count + ' item(ns)';
    items.push('<span class="status-item">' + tail + (sel ? ' · ' + sel + ' selecionado(s)' : '') + '</span>');
    if (statusFlash) items.push('<span class="status-item badge-ok">' + esc(statusFlash) + '</span>');
    left.innerHTML = items.join('');

    const r = [];
    const usage = U.listing.usage;
    if (usage && U.view === 'files' && usage.total > 0) {
      const pct = Math.min(100, Math.round((usage.used / usage.total) * 100));
      r.push('<span class="status-item" title="Espaço em disco">' + ic('disk') + humanSize(usage.free) + ' livres (' + pct + '% usado)</span>');
    }
    const slides = U.slideshow.on ? '<span class="status-item badge-ok">' + ic('play') + 'Slideshow ' + esc(U.slideshow.mode) + ' · ' + U.slideshow.interval + 's</span>' : '';
    if (slides) r.push(slides);
    const net = U.netStatus;
    if (net) r.push('<span class="status-item" title="Este dispositivo na rede local"><span class="status-dot ok"></span>' + esc(net.name) + ' · :' + net.port + '</span>');
    const hw = (st.hwdec || 'auto-safe');
    const hwLabel = hw === 'no' ? 'CPU' : hw === 'vaapi' ? 'VA-API' : hw === 'nvdec' ? 'NVDEC' : 'Auto';
    r.push('<span class="status-item" title="Aceleração de vídeo">' + ic('gpu') + hwLabel + (st.renderer === 'cpu' ? ' (CPU)' : '') + '</span>');
    const jobsRunning = U.jobs.filter((j) => j.status === 'running').length;
    if (jobsRunning) r.push('<span class="status-item badge-warn" style="cursor:pointer" id="statusJobs">' + ic('convert') + jobsRunning + ' em andamento</span>');
    right.innerHTML = r.join('');
    const sj = $('#statusJobs');
    if (sj) sj.onclick = () => { U.jobsOpen = true; openJobsModal(); };
  }

  // ------------------------------------------------------------------ dropdowns
  function closeDropdown() {
    if (U.dropdown) {
      U.dropdown.el.remove();
      U.dropdown = null;
    }
    $$('.menu-btn.active, .icon-btn.active').forEach((b) => b.classList.remove('active'));
  }
  function buildDropdown(items, opts) {
    const el = document.createElement('div');
    el.className = 'dropdown-panel open';
    for (const it of items) {
      if (!it) continue;
      if (it.separator) { const sep = document.createElement('div'); sep.className = 'drop-sep'; el.appendChild(sep); continue; }
      if (it.header) { const h = document.createElement('div'); h.className = 'drop-head'; h.textContent = it.header; el.appendChild(h); continue; }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'drop-item' + (it.danger ? ' danger' : '');
      btn.disabled = !!it.disabled;
      let html = '';
      if (it.checked !== undefined) html += '<span class="drop-check">' + (it.checked ? ic('check') : '') + '</span>';
      if (it.icon) html += '<span class="ui-icon" style="display:inline-flex">' + ic(it.icon) + '</span>';
      html += '<span class="ui-text" style="flex:1">' + esc(it.label) + '</span>';
      if (it.keys) html += '<span class="muted-shortcut">' + esc(it.keys) + '</span>';
      if (it.children) html += '<span class="ctx-sub">' + ic('chevron-right') + '</span>';
      btn.innerHTML = html;
      if (it.checked !== undefined) btn.classList.add('checked');
      const activate = (ev) => {
        if (it.disabled) return;
        if (it.children) {
          ev.stopPropagation();
          const rect = btn.getBoundingClientRect();
          const sub = buildDropdown(typeof it.children === 'function' ? it.children() : it.children, {});
          document.body.appendChild(sub);
          const w = sub.offsetWidth, h = sub.offsetHeight;
          let left = rect.right + 4, top = rect.top;
          if (left + w > innerWidth - 8) left = Math.max(8, rect.left - w - 4);
          if (top + h > innerHeight - 8) top = Math.max(8, innerHeight - h - 8);
          sub.style.left = left + 'px'; sub.style.top = top + 'px';
          // fecha o submenu ao sair com o mouse ou clicar
          const closeSub = (e) => {
            if (sub.contains(e.target) || e.target === btn || btn.contains(e.target)) return;
            sub.remove();
            document.removeEventListener('mousedown', closeSub, true);
          };
          setTimeout(() => document.addEventListener('mousedown', closeSub, true), 0);
          sub.addEventListener('click', (e) => {
            if (e.target.closest('.drop-item') && !e.target.closest('.drop-item').classList.contains('sub-open')) {
              sub.remove(); closeSub({ target: null });
            }
          });
          return;
        }
        closeDropdown();
        if (it.action) Promise.resolve(it.action(ev)).catch((e) => toast(e.message || String(e), 'error'));
      };
      btn.addEventListener('click', activate);
      el.appendChild(btn);
    }
    return el;
  }
  function openDropdown(anchor, items) {
    const wasSame = U.dropdown && U.dropdown.anchor === anchor;
    closeDropdown();
    if (wasSame) return;
    const el = buildDropdown(items, {});
    document.body.appendChild(el);
    const rect = anchor.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = rect.left;
    if (left + w > innerWidth - 8) left = Math.max(8, innerWidth - w - 8);
    let top = rect.bottom + 4;
    if (top + h > innerHeight - 8) top = Math.max(8, rect.top - h - 4);
    el.style.left = left + 'px'; el.style.top = top + 'px';
    U.dropdown = { el, anchor };
    anchor.classList.add('active');
  }
  function toggleDropdown(anchor, items) { openDropdown(anchor, typeof items === 'function' ? items() : items); }

  // ------------------------------------------------------------------ modais
  function openModal(opts) {
    const backdrop = $('#modalBackdrop'), box = $('#modalBox');
    $('#modalTitle').innerHTML = (opts.icon ? ic(opts.icon) : '') + '<span>' + esc(opts.title || '') + '</span>';
    box.className = 'modal' + (opts.size ? ' ' + opts.size : '');
    const body = $('#modalBody'), foot = $('#modalFoot');
    body.innerHTML = opts.bodyHtml || '';
    foot.innerHTML = opts.footHtml || '';
    foot.style.display = opts.footHtml ? '' : 'none';
    backdrop.hidden = false;
    U.modal = { onClose: opts.onClose, onOpen: opts.onOpen, dismissable: opts.dismissable !== false };
    // foco inicial
    setTimeout(() => {
      const first = body.querySelector('input:not([type=hidden]), select, textarea');
      if (first) first.focus();
      if (opts.onOpen) opts.onOpen(body, foot);
    }, 0);
  }
  function closeModal() {
    const backdrop = $('#modalBackdrop');
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    const m = U.modal; U.modal = null;
    $('#modalBody').innerHTML = ''; $('#modalFoot').innerHTML = '';
    if (m && m.onClose) { try { m.onClose(); } catch (_) {} }
  }
  function modalButtons(okLabel, onOk, cancelLabel, okIcon) {
    $('#modalFoot').innerHTML = '<button type="button" class="btn ghost-btn" id="modalCancelBtn">' + esc(cancelLabel || 'Cancelar') + '</button>' +
      '<button type="button" class="btn accent-btn" id="modalOkBtn">' + (okIcon ? ic(okIcon) : '') + '<span>' + esc(okLabel || 'OK') + '</span></button>';
    $('#modalCancelBtn').onclick = closeModal;
    const ok = $('#modalOkBtn');
    if (onOk) ok.onclick = async () => {
      ok.disabled = true;
      try { await onOk(); } catch (e) { toast(e.message || String(e), 'error'); }
      finally { ok.disabled = false; }
    };
  }
  function confirmDialog(title, message, okLabel, onOk, danger) {
    openModal({
      title, icon: danger ? 'delete' : 'help', size: 'narrow',
      bodyHtml: '<p style="font-size:.95rem;line-height:1.5">' + message + '</p>',
      footHtml: '<button type="button" class="btn ghost-btn" id="cfCancel">Cancelar</button><button type="button" class="btn ' + (danger ? 'danger-btn' : 'accent-btn') + '" id="cfOk">' + esc(okLabel || 'Confirmar') + '</button>',
    });
    $('#cfCancel').onclick = closeModal;
    $('#cfOk').onclick = async () => {
      const btn = $('#cfOk'); btn.disabled = true;
      try { await onOk(); closeModal(); } catch (e) { toast(e.message || String(e), 'error'); btn.disabled = false; }
    };
  }

  // ------------------------------------------------------------------ temas / escala / exibição
  const ACCENTS = [
    ['red', 'Vermelho', '#e05a47'], ['orange', 'Laranja', '#e08a47'], ['yellow', 'Amarelo', '#d8b23c'],
    ['green', 'Verde', '#45b07d'], ['teal', 'Verde-azulado', '#38b2ac'], ['cyan', 'Ciano', '#47b5d8'],
    ['blue', 'Azul', '#4d8fe0'], ['purple', 'Roxo', '#9b6fe0'], ['pink', 'Rosa', '#e05a9b'],
  ];
  const COLOR_RE = /^(#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\(\s*[\d.]+\s*[, ]\s*[\d.]+\s*[, ]\s*[\d.]+\s*(?:[,/]\s*[\d.]+%?\s*)?\)|hsla?\(\s*[\d.]+(?:deg)?\s*[, ]\s*[\d.]+%\s*[, ]\s*[\d.]+%\s*(?:[,/]\s*[\d.]+%?\s*)?\))$/i;
  function isValidCssColor(v) { return COLOR_RE.test(String(v || '').trim()); }
  function parseCssColor(value) {
    const c = String(value || '').trim();
    if (!isValidCssColor(c)) return null;
    const hex = /^#([0-9a-f]{3,8})$/i.exec(c);
    if (hex) {
      let h = hex[1];
      if (h.length === 3 || h.length === 4) h = h.split('').map((x) => x + x).join('');
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      const a = h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, Math.max(0, Math.min(1, a))];
    }
    // rgb()/hsl(): deixa o navegador normalizar para rgb/rgba.
    const el = document.createElement('span');
    el.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;color:' + c;
    document.body.appendChild(el);
    const rgb = getComputedStyle(el).color;
    el.remove();
    const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+)(%?))?\s*\)$/i.exec(rgb);
    if (!m) return null;
    let a = 1;
    if (m[4] != null) a = m[5] === '%' ? Number(m[4]) / 100 : Number(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), Math.max(0, Math.min(1, a))];
  }
  // Texto sempre legível sobre o fundo: preto em fundos claros, branco em fundos escuros.
  function contrastTextForBg(bgColor, theme) {
    const rgba = parseCssColor(bgColor);
    if (!rgba) return '';
    const base = theme === 'light' ? [238, 241, 245] : [16, 18, 21];
    const rgb = rgba.slice(0, 3).map((v, i) => v * rgba[3] + base[i] * (1 - rgba[3]));
    const lin = (v) => { const x = Math.max(0, Math.min(255, v)) / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    const lum = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
    return lum > 0.179 ? '#000000' : '#ffffff';
  }
  function applyTextContrast(bgColor, theme) {
    const root = document.documentElement;
    const text = bgColor ? contrastTextForBg(bgColor, theme) : '';
    for (const k of ['--text-primary', '--text-secondary', '--text-muted']) {
      if (text) root.style.setProperty(k, text);
      else root.style.removeProperty(k);
    }
  }
  function withAlpha(color, alpha) {
    const c = String(color || '').trim();
    const a = Math.max(0, Math.min(1, Number(alpha)));
    let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
    if (m) {
      let h = m[1]; if (h.length === 3) h = h.split('').map((x) => x + x).join('');
      const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
      return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + a.toFixed(2) + ')';
    }
    m = /^rgba?\(([^)]+)\)$/i.exec(c);
    if (m) {
      const parts = m[1].split(/[\s,\/]+/).filter(Boolean);
      if (parts.length >= 3) return 'rgba(' + parts[0] + ', ' + parts[1] + ', ' + parts[2] + ', ' + a.toFixed(2) + ')';
    }
    return c;
  }
  function applyExtensionVisuals() {
    const root = document.documentElement, body = document.body;
    const ext = (U.env && U.env.gnomeInfo && U.env.gnomeInfo.extensions) || {};
    const b = ext.blurMyShell || {}, d = ext.dhruva || {};
    // Extensões só estilizam a janela translúcida; com fundo sólido/tema a interface
    // mantém a cor de fundo geral em 100% das regiões.
    const transparent = !!(U.settings && U.settings.windowTransparent);
    const blurOn = transparent && !!(b.installed && b.enabled);
    const dhOn = transparent && !!(d.installed && d.enabled);
    body.classList.toggle('ext-blur-shell', blurOn);
    body.classList.toggle('ext-dhruva', dhOn);
    const set = (k, v) => { if (v === '' || v == null) root.style.removeProperty(k); else root.style.setProperty(k, String(v)); };
    if (blurOn) {
      const rad = Math.max(0, Math.min(96, Number(b.radius != null ? b.radius : b.sigma) || 30));
      set('--ext-blur-radius', rad + 'px');
      set('--ext-blur-brightness', Math.max(0, Math.min(1, Number(b.brightness) || 0.6)).toFixed(2));
      set('--ext-blur-intensity', Math.round((rad / 30) * 100) + '%');
    } else {
      set('--ext-blur-radius', ''); set('--ext-blur-brightness', ''); set('--ext-blur-intensity', '');
    }
    if (dhOn) {
      const rad = Math.max(4, Math.min(22, Number(d.borderRadius) || 18));
      const op = Math.max(0.35, Math.min(1, (Number(d.backgroundOpacity) || 75) / 100));
      const bg = isValidCssColor(d.backgroundColor) ? d.backgroundColor : '';
      set('--ext-radius', rad + 'px');
      set('--ext-opacity', op.toFixed(2));
      set('--ext-bg', bg);
      set('--ext-bg-rgba', bg ? withAlpha(bg, op) : '');
      set('--ext-stroke', isValidCssColor(d.strokeColor) ? d.strokeColor : '');
      set('--ext-indicator', isValidCssColor(d.indicatorColor) ? d.indicatorColor : '');
      if (d.blurEnabled) {
        const inten = Math.max(0, Math.min(100, Number(d.blurIntensity) || 40));
        const tint = isValidCssColor(d.blurTintColor) ? d.blurTintColor : '';
        set('--ext-blur-radius', Math.max(4, Math.round(inten * 0.8)) + 'px');
        set('--ext-blur-intensity', inten + '%');
        set('--ext-tint', tint);
        set('--ext-tint-rgba', tint ? withAlpha(tint, Math.max(0, Math.min(0.8, Number(d.blurTintOpacity) || 0.25))) : '');
        set('--ext-blur-brightness', Math.max(0, Math.min(1.5, Number(d.blurBrightness) || 0.25)).toFixed(2));
      } else {
        set('--ext-tint', '');
        set('--ext-tint-rgba', '');
      }
    } else {
      ['--ext-radius', '--ext-opacity', '--ext-bg', '--ext-bg-rgba', '--ext-stroke', '--ext-indicator', '--ext-tint', '--ext-tint-rgba'].forEach((k) => set(k, ''));
    }
  }
  function applyVisualSettings() {
    const st = U.settings || {};
    const theme = st.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    const scale = Number(st.uiScale) || 1;
    document.documentElement.style.setProperty('--ui-scale', String(scale));
    // Janela translúcida (vidro fosco): o blur é aplicado pela extensão GNOME.
    const transparent = !!st.windowTransparent;
    document.documentElement.classList.toggle('window-transparent', transparent);
    document.body.classList.toggle('window-transparent', transparent);
    const extInfo = (U.env && U.env.gnomeInfo && U.env.gnomeInfo.extensions) || {};
    const dhExt = extInfo.dhruva || {};
    let winAlpha = Math.max(0.35, Math.min(1, Number(st.windowOpacity) || 0.86));
    if (dhExt.installed && dhExt.enabled && Math.abs(winAlpha - 0.86) < 0.001) {
      winAlpha = Math.max(0.35, Math.min(1, (Number(dhExt.backgroundOpacity) || 75) / 100));
    }
    document.documentElement.style.setProperty('--win-alpha', winAlpha.toFixed(2));
    document.body.dataset.accent = st.accent || 'red';
    const accentColor = (ACCENTS.find((a) => a[0] === (st.accent || 'red')) || ACCENTS[0])[2];
    let iconColor = String(st.iconColor || '').trim();
    if (iconColor === 'accent') iconColor = accentColor;
    if (isValidCssColor(iconColor)) {
      document.documentElement.style.setProperty('--icon-color', iconColor);
      document.body.classList.add('has-icon-color');
    } else {
      document.documentElement.style.removeProperty('--icon-color');
      document.body.classList.remove('has-icon-color');
    }
    const bgColor = String(st.bgColor || '').trim();
    const rootEl = document.documentElement;
    if (isValidCssColor(bgColor)) {
      rootEl.style.setProperty('--custom-bg', bgColor);
      rootEl.style.setProperty('--custom-bg-rgba', withAlpha(bgColor, winAlpha));
      rootEl.classList.add('has-bg-color');
      document.body.classList.add('has-bg-color');
      applyTextContrast(bgColor, theme);
    } else {
      rootEl.style.removeProperty('--custom-bg');
      rootEl.style.removeProperty('--custom-bg-rgba');
      rootEl.style.removeProperty('--bg-app');
      rootEl.classList.remove('has-bg-color');
      document.body.classList.remove('has-bg-color');
      applyTextContrast('', theme);
    }
    applyExtensionVisuals();
    const mode = st.displayMode || 'both';
    document.body.classList.toggle('display-icons-only', mode === 'icons');
    document.body.classList.toggle('display-text-only', mode === 'text');
    document.body.classList.toggle('icons-filled', !!st.iconsFilled);
    $('#app').classList.toggle('menu-hidden', U.menuHidden);
    const leftPanel = $('#leftPanel'), rightPanel = $('#rightPanel');
    leftPanel.classList.toggle('hidden-panel', !st.showLeft);
    rightPanel.classList.toggle('hidden-panel', !st.showRight);
    leftPanel.classList.toggle('collapsed', !!st.leftCollapsed);
    rightPanel.classList.toggle('collapsed', !!st.rightCollapsed);
    const lw = Math.max(10, Math.min(33, Number(st.leftWidth) || 16.5));
    const rw = Math.max(12, Math.min(42, Number(st.rightWidth) || 21));
    document.documentElement.style.setProperty('--left-width', lw + 'rem');
    document.documentElement.style.setProperty('--right-width', rw + 'rem');
    const lr = $('#leftResizer'), rr = $('#rightResizer');
    if (lr) lr.classList.toggle('disabled', !st.showLeft || !!st.leftCollapsed);
    if (rr) rr.classList.toggle('disabled', !st.showRight || !!st.rightCollapsed);
    const clb = $('#collapseLeftBtn');
    if (clb) {
      const expanded = st.showLeft && !st.leftCollapsed;
      clb.innerHTML = ic(expanded ? 'chevron-left' : 'chevron-right');
      clb.title = expanded ? 'Retrair painel esquerdo (Alt+F)' : 'Expandir/mostrar painel esquerdo (Alt+F)';
    }
    const crb = $('#collapseRightBtn');
    if (crb) {
      const expanded = st.showRight && !st.rightCollapsed;
      crb.innerHTML = ic(expanded ? 'chevron-right' : 'chevron-left');
      crb.title = expanded ? 'Retrair painel direito (Alt+Y)' : 'Expandir/mostrar painel direito (Alt+Y)';
    }
    const zoomSize = Math.max(60, Math.min(200, Number(st.gridSize) || 100));
    document.documentElement.style.setProperty('--zoom-scale', (zoomSize / 100).toFixed(2));
    const grid = $('#grid');
    if (grid) {
      grid.classList.toggle('no-thumbs', !st.showThumbnails);
      grid.classList.toggle('no-names', !st.showNames);
      grid.classList.toggle('no-ext', !st.showExtensions);
      grid.classList.toggle('show-details', !!st.showDetails);
      grid.classList.toggle('show-dir', !!st.showDirectory);
      grid.classList.toggle('list-view', st.viewMode === 'list');
      grid.style.setProperty('--card-size', (zoomSize / 100 * 9.6).toFixed(2) + 'rem');
    }
    const zr = $('#zoomRange');
    if (zr) { zr.value = String(st.gridSize || 100); $('#zoomValue').textContent = (st.gridSize || 100) + '%'; }
    document.body.classList.toggle('view-list', st.viewMode === 'list');
  }

  async function patchSettings(patch, opts) {
    const updated = await rpc('settings.patch', { patch });
    U.settings = updated;
    if (U.app) U.app.settings = updated;
    applyVisualSettings();
    if (!opts || !opts.silent) renderChrome();
    return updated;
  }

  // ------------------------------------------------------------------ ícones / rótulos personalizáveis
  function ovIcon(key, fallback) { return (U.settings && U.settings.iconOverrides && U.settings.iconOverrides[key]) || fallback; }
  function ovLabel(key, fallback) { return (U.settings && U.settings.labelOverrides && U.settings.labelOverrides[key]) || fallback; }
  const IMG_OV_PREFIX = 'img:';
  const CUSTOM_ICON_EXTS = ['svg', 'png', 'jpg', 'jpeg', 'bmp', 'gif'];
  function isValidIconImage(path) { return CUSTOM_ICON_EXTS.includes(extOf(path)); }
  // Nomes freedesktop/GNOME usados por /theme-icon (o backend confirma quais existem no tema atual).
  const THEME_ICON_MAP = {
    folder: 'folder', 'folder-open': 'folder-open', home: 'user-home', desktop: 'user-desktop',
    document: 'x-office-document', download: 'folder-downloads', image: 'image-x-generic',
    video: 'video-x-generic', audio: 'audio-x-generic', trash: 'user-trash',
    disk: 'drive-harddisk', usb: 'drive-removable-media-usb', sdcard: 'drive-removable-media',
    phone: 'phone', server: 'network-workgroup', peers: 'network-workgroup', cloud: 'folder-remote',
    file: 'text-x-generic', 'file-text': 'text-x-generic', 'file-code': 'text-x-script',
    'file-shell': 'text-x-script', 'file-json': 'application-json', 'file-config': 'text-x-generic',
    'file-pdf': 'application-pdf', 'file-sheet': 'x-office-spreadsheet',
    'file-slides': 'x-office-presentation', 'file-font': 'font-x-generic',
    package: 'package-x-generic', archive: 'package-x-generic', book: 'x-office-document',
  };
  const PLACE_THEME_ICONS = {
    home: 'user-home', desktop: 'user-desktop', documents: 'folder-documents',
    downloads: 'folder-downloads', pictures: 'folder-pictures', videos: 'folder-videos', music: 'folder-music',
  };
  function themeIconName(name, key) {
    if (key && key.startsWith('place.')) {
      const id = key.slice(6);
      if (PLACE_THEME_ICONS[id]) return PLACE_THEME_ICONS[id];
    }
    return THEME_ICON_MAP[name] || null;
  }
  // Renderiza um ícone: tema do GNOME (rota /theme-icon) quando disponível,
  // imagem personalizada escolhida pelo usuário, ou o SVG embutido de fallback.
  function renderIcon(name, cls, key) {
    const s = String(name || '');
    if (s.startsWith(IMG_OV_PREFIX)) {
      const p = s.slice(IMG_OV_PREFIX.length);
      if (p) return '<img class="custom-ico' + (cls ? ' ' + cls : '') + '" src="' + esc(fileUrl(p)) + '" alt="" draggable="false" onerror="this.style.display=\'none\'">';
    }
    const st = U.settings || {};
    if (st.systemIcons === true) {
      const tn = themeIconName(s, key);
      if (tn && U.themeIcons && U.themeIcons[tn]) {
        return '<img class="theme-ico' + (cls ? ' ' + cls : '') + '" src="' + esc(themeIconUrl(tn, 48)) + '" alt="" draggable="false" loading="lazy" decoding="async">';
      }
    }
    return ic(s || 'file', cls || '');
  }
  function ovIconHtml(key, fallback, cls) { return renderIcon(ovIcon(key, fallback), cls, key); }
  function iconSpan(key, fallback, cls) { return '<span class="ui-icon" style="display:inline-flex" data-ov-icon="' + esc(key) + '">' + ovIconHtml(key, fallback, cls || '') + '</span>'; }
  // Ícone de arquivo conforme a extensão (ícones padrão do sistema: .md, .txt, .js, .json, .deb…).
  const FILE_ICON_BY_EXT = {
    txt: 'file-text', md: 'file-text', markdown: 'file-text', rtf: 'file-text', log: 'file-text', nfo: 'file-text', doc: 'file-text', docx: 'file-text', odt: 'file-text',
    js: 'file-code', mjs: 'file-code', cjs: 'file-code', ts: 'file-code', tsx: 'file-code', jsx: 'file-code', html: 'file-code', htm: 'file-code', css: 'file-code', scss: 'file-code', py: 'file-code', rs: 'file-code', c: 'file-code', h: 'file-code', cpp: 'file-code', hpp: 'file-code', java: 'file-code', go: 'file-code', rb: 'file-code', php: 'file-code', lua: 'file-code', sql: 'file-code', vue: 'file-code', svelte: 'file-code', swift: 'file-code', kt: 'file-code',
    json: 'file-json', jsonc: 'file-json', yaml: 'file-json', yml: 'file-json', xml: 'file-json', toml: 'file-json', ini: 'file-config', cfg: 'file-config', conf: 'file-config', env: 'file-config', desktop: 'file-config', service: 'file-config', properties: 'file-config',
    pdf: 'file-pdf',
    xls: 'file-sheet', xlsx: 'file-sheet', xlsm: 'file-sheet', ods: 'file-sheet', csv: 'file-sheet', tsv: 'file-sheet',
    ppt: 'file-slides', pptx: 'file-slides', odp: 'file-slides', key: 'file-slides',
    sh: 'file-shell', bash: 'file-shell', zsh: 'file-shell', fish: 'file-shell', bat: 'file-shell', cmd: 'file-shell', ps1: 'file-shell',
    deb: 'package', rpm: 'package', appimage: 'package', flatpak: 'package', apk: 'package', snap: 'package', flatpakref: 'package',
    ttf: 'file-font', otf: 'file-font', woff: 'file-font', woff2: 'file-font', ttc: 'file-font',
    epub: 'book', mobi: 'book', azw3: 'book', djvu: 'book',
    zip: 'archive', '7z': 'archive', rar: 'archive', tar: 'archive', gz: 'archive', xz: 'archive', bz2: 'archive', tgz: 'archive', txz: 'archive', zst: 'archive', iso: 'archive',
  };
  function fileIconFor(entry) {
    if (!entry) return 'file';
    if (entry.isDir) return 'folder';
    return FILE_ICON_BY_EXT[entry.ext || extOf(entry.name)] || null;
  }

  // ------------------------------------------------------------------ MENUBAR
  function menuFile() {
    const st = U.settings || {};
    return [
      { label: ovLabel('menu.file.addFolder', 'Adicionar pasta…'), icon: 'folder', keys: 'Ctrl+O', action: addFolderDialog },
      { label: 'Atualizar pastas', icon: 'refresh', keys: 'F5', action: async () => { await loadLeftData(); await reloadCurrent(); toast('Pastas atualizadas', 'ok'); } },
      { separator: true },
      { label: 'Abrir pasta do usuário (/home)', icon: 'home', action: () => navigateHome() },
      { label: 'Nova pasta…', icon: 'plus', keys: 'Ctrl+Shift+N', action: newFolderDialog },
      { separator: true },
      { label: 'Exportar template…', icon: 'export', action: exportTemplateDialog },
      { label: 'Importar template…', icon: 'import', action: importTemplateDialog },
      { separator: true },
      { label: U.menuHidden ? 'Mostrar menu superior' : 'Ocultar menu superior', icon: 'menu', keys: shortcutKeys('toggle-menu', 'Alt+M'), action: toggleMenuBar },
      { label: 'Painel esquerdo', icon: 'panel-left', keys: shortcutKeys('toggle-left', 'Alt+F'), checked: !!st.showLeft, action: () => patchSettings({ showLeft: !st.showLeft, leftCollapsed: false }) },
      { label: 'Painel direito', icon: 'panel-right', keys: shortcutKeys('toggle-right', 'Alt+Y'), checked: !!st.showRight, action: () => patchSettings({ showRight: !st.showRight, rightCollapsed: false }) },
      { label: 'Atalhos…', icon: 'keyboard', keys: shortcutKeys('shortcuts-window', 'Ctrl+Shift+K'), action: openShortcutsWindow },
      { label: 'Tela cheia', icon: 'fullscreen', keys: shortcutKeys('fullscreen', 'F11'), action: toggleFullscreen },
      { separator: true },
      { label: 'Sair', icon: 'exit', keys: 'Alt+F4', danger: true, action: quitApp },
    ];
  }
  function openAccentModal() {
    const st = U.settings || {};
    const cur = st.accent || 'red';
    const curAccColor = (ACCENTS.find((a) => a[0] === cur) || ACCENTS[0])[2];
    const curIconRaw = String(st.iconColor || '').trim();
    const customIcon = isValidCssColor(curIconRaw) ? curIconRaw : '';
    const effective = curIconRaw === 'accent' ? curAccColor : (customIcon || '');
    const iconPreview = (col) => ['folder', 'image', 'video', 'document', 'app', 'settings', 'palette', 'search'].map((n) =>
      '<span class="icon-preview-chip" style="color:' + esc(col || curAccColor) + '">' + ic(n) + '</span>').join('') +
      '<span class="icon-preview-btn" style="color:' + esc(col || curAccColor) + ';border-color:' + esc(col || curAccColor) + '">' + ic('folder') + '<span>Botão</span></span>';
    openModal({
      title: 'Paleta de cores do tema', icon: 'palette', size: 'wide',
      bodyHtml: '<div class="hint">Escolha a cor de destaque do tema. Ela é aplicada aos botões, abas ativas e ícones vetoriais, e salva nas preferências.</div>' +
        '<div class="accent-grid" id="accentGrid">' + ACCENTS.map(([id, label, color]) =>
          '<button type="button" class="accent-choice' + (cur === id ? ' active' : '') + '" data-accent-pick="' + id + '" title="' + esc(label) + '">' +
          '<span class="accent-swatch" style="background:' + color + '"></span><span class="accent-name">' + esc(label) + '</span></button>').join('') + '</div>' +
        '<div class="palette-section">' +
          '<div class="palette-section-title">Cor dos ícones e botões vetoriais</div>' +
          '<div class="hint">Padrão do tema mantém cada ícone com sua cor original; "Seguir a paleta" pinta todos os ícones e botões vetoriais com a cor de destaque acima; você também pode digitar uma cor própria.</div>' +
          '<div class="palette-icon-modes" id="iconModeRow">' +
            '<button type="button" class="btn small" data-icon-mode="auto"><span class="ui-icon">' + ic('palette') + '</span><span>Padrão do tema</span></button>' +
            '<button type="button" class="btn small" data-icon-mode="accent"><span class="ui-icon">' + ic('check') + '</span><span>Seguir a paleta</span></button>' +
            ACCENTS.map(([id, label, color]) => '<button type="button" class="icon-swatch" data-icon-swatch="' + color + '" title="' + esc(label) + ' — aplicar nos ícones" style="background:' + color + '"></button>').join('') +
          '</div>' +
          '<div class="field-row" style="margin-top:.45rem;flex-wrap:wrap">' +
            '<input type="color" id="iconColorPick" class="color-pick" value="' + esc(/^#[0-9a-f]{6}$/i.test(effective || curAccColor) ? (effective || curAccColor) : curAccColor) + '" title="Escolher cor dos ícones">' +
            '<input type="text" id="iconColorText" class="input" style="flex:1;min-width:9rem" placeholder="#e05a47, rgb(224, 90, 71)…" value="' + esc(customIcon) + '">' +
            '<button type="button" class="btn small accent-btn" id="iconColorApply"><span class="ui-icon">' + ic('check') + '</span><span>Aplicar cor</span></button>' +
          '</div>' +
          '<div class="icon-color-preview" id="iconColorPreview"></div>' +
        '</div>',
      footHtml: '<button type="button" class="btn accent-btn" id="accentCloseBtn">' + ic('check') + '<span>Concluir</span></button>',
    });
    const previewEl = $('#iconColorPreview');
    const refreshIconUI = () => {
      const s = U.settings || {};
      const raw = String(s.iconColor || '').trim();
      const isCustom = isValidCssColor(raw);
      const isAccent = raw === 'accent';
      const acc = (ACCENTS.find((a) => a[0] === (s.accent || 'red')) || ACCENTS[0])[2];
      const eff = isAccent ? acc : (isCustom ? raw : '');
      $$('#iconModeRow [data-icon-mode]').forEach((b) => {
        b.classList.toggle('active-state', (b.dataset.iconMode === 'auto' && !raw) || (b.dataset.iconMode === 'accent' && isAccent));
      });
      const pick = $('#iconColorPick'); if (pick && /^#[0-9a-f]{6}$/i.test(eff || acc)) pick.value = eff || acc;
      if (previewEl) previewEl.innerHTML = iconPreview(eff);
    };
    const applyIconColor = async (val, msg) => {
      try {
        await patchSettings({ iconColor: val });
        refreshIconUI();
        toast(msg || (val === 'accent' ? 'Ícones e botões seguem a paleta do tema' : val ? 'Cor dos ícones aplicada: ' + val : 'Ícones com as cores padrão do tema'), 'ok');
      } catch (e) { toast(e.message || String(e), 'error'); }
    };
    refreshIconUI();
    $$('#accentGrid [data-accent-pick]').forEach((b) => {
      b.onclick = async () => {
        try {
          const rawIcon = String((U.settings || {}).iconColor || '').trim();
          // A paleta também pinta os botões e ícones vetoriais, a menos que o usuário
          // tenha escolhido uma cor própria de ícone (que é preservada).
          const patch = { accent: b.dataset.accentPick };
          if (!rawIcon || rawIcon === 'accent') patch.iconColor = 'accent';
          await patchSettings(patch);
          $$('#accentGrid [data-accent-pick]').forEach((x) => x.classList.toggle('active', x === b));
          refreshIconUI();
          const col = (ACCENTS.find((a) => a[0] === b.dataset.accentPick) || [])[1] || '';
          toast('Cor do tema: ' + col, 'ok');
        } catch (e) { toast(e.message || String(e), 'error'); }
      };
    });
    $$('#iconModeRow [data-icon-mode]').forEach((b) => {
      b.onclick = () => applyIconColor(b.dataset.iconMode === 'accent' ? 'accent' : '');
    });
    $$('#iconModeRow [data-icon-swatch]').forEach((b) => {
      b.onclick = () => { const t = $('#iconColorText'); if (t) t.value = b.dataset.iconSwatch; applyIconColor(b.dataset.iconSwatch); };
    });
    const pick = $('#iconColorPick'), txt = $('#iconColorText');
    if (pick) pick.oninput = () => { if (txt) txt.value = pick.value; applyIconColor(pick.value); };
    if (txt) {
      txt.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const v = txt.value.trim(); if (v && !isValidCssColor(v)) { toast('Valor de cor inválido', 'error'); return; } applyIconColor(v); } };
      txt.oninput = () => { if (previewEl) previewEl.innerHTML = iconPreview(isValidCssColor(txt.value.trim()) ? txt.value.trim() : ''); };
    }
    const applyBtn = $('#iconColorApply');
    if (applyBtn) applyBtn.onclick = () => {
      const v = (txt && txt.value || '').trim();
      if (v && !isValidCssColor(v)) { toast('Valor de cor inválido. Use #rrggbb, rgb(...) ou hsl(...)', 'error'); return; }
      applyIconColor(v);
    };
    const closeBtn = $('#accentCloseBtn'); if (closeBtn) closeBtn.onclick = closeModal;
  }

  function openBgColorModal() {
    const st = U.settings || {};
    const cur = String(st.bgColor || '').trim();
    const root = document.documentElement;
    let defaultBg = getComputedStyle(root).getPropertyValue('--bg-app').trim();
    if (!isValidCssColor(defaultBg)) defaultBg = st.theme === 'light' ? '#eef1f5' : '#101215';
    const pickVal = /^#[0-9a-f]{6}$/i.test(cur) ? cur : (/^#[0-9a-f]{6}$/i.test(defaultBg) ? defaultBg : '#101215');
    const presets = ['#101215', '#171a1f', '#0f1720', '#1e1b2e', '#14201b', '#eef1f5', '#f6f8fa', '#f4efe6'];
    openModal({
      title: 'Cor de fundo da interface', icon: 'brush-window', size: 'narrow',
      bodyHtml: '<div class="hint">Digite um valor de cor (hex, rgb ou hsl) ou escolha na paleta. A cor é aplicada a 100% do fundo da interface em tempo real; abas e itens selecionáveis continuam seguindo a paleta de destaque.</div>' +
        '<div class="bg-preview" id="bgPreview">' +
          '<div class="bg-preview-panel"><span></span><span></span><span></span><span></span></div>' +
          '<div class="bg-preview-window"><div class="bg-preview-bar"></div><div class="bg-preview-cards"><i></i><i></i><i></i><i></i></div></div>' +
        '</div>' +
        '<div class="field"><span>Valor da cor</span><div class="field-row">' +
          '<input type="color" id="bgColorPick" class="color-pick" value="' + esc(pickVal) + '" title="Escolher na paleta">' +
          '<input id="bgColorText" class="input" type="text" placeholder="#101215, rgb(16, 18, 21)…" value="' + esc(cur) + '">' +
        '</div><div class="hint" id="bgColorHint">Deixe vazio para usar a cor padrão do tema.</div></div>' +
        '<div class="bg-swatches">' + presets.map((c) => '<button type="button" class="bg-swatch" data-bg-swatch="' + c + '" style="background:' + c + '" title="' + c + '"></button>').join('') + '</div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="bgColorReset">' + ic('refresh') + '<span>Padrão do tema</span></button><button type="button" class="btn" id="bgColorCancel">Cancelar</button><button type="button" class="btn accent-btn" id="bgColorOk">' + ic('check') + '<span>Aplicar</span></button>',
      onClose: () => applyVisualSettings(),
    });
    const preview = $('#bgPreview'), text = $('#bgColorText'), pick = $('#bgColorPick'), hint = $('#bgColorHint');
    const show = (raw) => {
      const val = String(raw || '').trim();
      const valid = isValidCssColor(val);
      const winAlphaNow = Math.max(0.35, Math.min(1, Number((U.settings || {}).windowOpacity) || 0.86));
      if (valid) {
        root.style.setProperty('--custom-bg', val);
        root.style.setProperty('--custom-bg-rgba', withAlpha(val, winAlphaNow));
        root.classList.add('has-bg-color');
        document.body.classList.add('has-bg-color');
      } else {
        root.style.removeProperty('--custom-bg');
        root.style.removeProperty('--custom-bg-rgba');
        root.classList.remove('has-bg-color');
        document.body.classList.remove('has-bg-color');
      }
      applyTextContrast(valid ? val : '', st.theme === 'dark' ? 'dark' : 'light');
      if (preview) preview.style.background = valid ? val : defaultBg;
      if (hint) {
        hint.textContent = val ? (valid ? 'Cor válida — prévia aplicada.' : 'Valor inválido. Use #rrggbb, rgb(...) ou hsl(...).') : 'Deixe vazio para usar a cor padrão do tema.';
        hint.classList.toggle('badge-danger', !!val && !valid);
        hint.classList.toggle('badge-ok', !!val && valid);
      }
    };
    show(cur);
    if (preview && !cur) preview.style.background = defaultBg;
    if (text) text.oninput = () => {
      const v = text.value.trim();
      show(v);
      if (pick && /^#[0-9a-f]{6}$/i.test(v)) pick.value = v;
    };
    if (pick) pick.oninput = () => { if (text) text.value = pick.value; show(pick.value); };
    $$('[data-bg-swatch]').forEach((b) => {
      b.onclick = () => {
        const c = b.dataset.bgSwatch;
        if (text) text.value = c;
        if (pick && /^#[0-9a-f]{6}$/i.test(c)) pick.value = c;
        show(c);
      };
    });
    const cancel = $('#bgColorCancel'); if (cancel) cancel.onclick = closeModal;
    const save = async (val) => {
      try {
        await patchSettings({ bgColor: val });
        closeModal();
        toast(val ? 'Cor de fundo aplicada' : 'Cor de fundo padrão do tema restaurada', 'ok');
      } catch (e) { toast(e.message || String(e), 'error'); }
    };
    const reset = $('#bgColorReset'); if (reset) reset.onclick = () => save('');
    const ok = $('#bgColorOk'); if (ok) ok.onclick = () => {
      const v = (text && text.value || '').trim();
      if (v && !isValidCssColor(v)) { toast('Valor de cor inválido. Use #rrggbb, rgb(...) ou hsl(...)', 'error'); return; }
      save(v);
    };
  }
  // ------------------------------------------------------------------ EXIBIR > EXTENSÕES
  function openExtensionsDialog(initialTab) {
    const hidden = new Set(hiddenExtSet());
    let active = EXT_GROUPS.some((g) => g.id === initialTab) ? initialTab : EXT_GROUPS[0].id;
    let saveChain = Promise.resolve();
    const persist = () => {
      const list = Array.from(hidden).sort();
      saveChain = saveChain.catch(() => {}).then(async () => {
        await patchSettings({ hiddenExtensions: list }, { silent: true });
        renderContent();
        if (U.view === 'files' || U.view === 'category' || U.view === 'search') renderStatus();
      }).catch((e) => toast(e.message || String(e), 'error'));
      return saveChain;
    };
    openModal({
      title: 'Extensões', icon: 'filter', size: 'wide',
      bodyHtml: '<div class="hint">Escolha quais formatos aparecem no explorador de arquivos. Desmarque um formato para ocultá-lo das pastas, categorias e buscas.</div>' +
        '<div class="modal-tabs ext-tabs" id="extTabs" role="tablist"></div>' +
        '<div class="ext-toolbar"><span class="hint" id="extSummary"></span><div class="ext-toolbar-actions">' +
        '<button type="button" class="btn small ghost-btn" id="extAllTab">' + ic('check') + '<span>Mostrar todos da aba</span></button>' +
        '<button type="button" class="btn small ghost-btn" id="extNoneTab">' + ic('close') + '<span>Ocultar todos da aba</span></button>' +
        '</div></div>' +
        '<div class="ext-grid" id="extGrid" role="tabpanel"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="extShowAll">' + ic('check') + '<span>Mostrar todos os formatos</span></button>' +
        '<button type="button" class="btn accent-btn" id="extDone">' + ic('check') + '<span>Concluir</span></button>',
    });
    const groupOf = () => EXT_GROUPS.find((g) => g.id === active) || EXT_GROUPS[0];
    const renderExtTabs = () => {
      const host = $('#extTabs'); if (!host) return;
      host.innerHTML = EXT_GROUPS.map((g) => {
        const hiddenCount = g.exts.filter((x) => hidden.has(x)).length;
        return '<button type="button" class="modal-tab' + (g.id === active ? ' active' : '') + '" data-ext-tab="' + g.id + '" role="tab" aria-selected="' + (g.id === active) + '">' +
          ic(g.icon) + '<span>' + esc(g.label) + '</span>' + (hiddenCount ? '<span class="lib-tab-count">-' + hiddenCount + '</span>' : '') + '</button>';
      }).join('');
      $$('#extTabs [data-ext-tab]').forEach((b) => { b.onclick = () => { active = b.dataset.extTab; renderExtTabs(); renderExtGrid(); }; });
    };
    const renderExtGrid = () => {
      const g = groupOf();
      const host = $('#extGrid'), summary = $('#extSummary');
      if (!host) return;
      const visibleCount = g.exts.filter((x) => !hidden.has(x)).length;
      if (summary) summary.textContent = g.label + ' — ' + visibleCount + ' de ' + g.exts.length + ' formato(s) visível(is)';
      host.innerHTML = g.exts.map((ex) => {
        const hiddenNow = hidden.has(ex);
        return '<label class="ext-option' + (hiddenNow ? ' hidden-ext' : '') + '" title="' + esc((hiddenNow ? 'Oculto' : 'Visível') + ': .' + ex) + '">' +
          '<input type="checkbox" data-ext="' + esc(ex) + '"' + (hiddenNow ? '' : ' checked') + '>' +
          '<span class="ext-dot">.</span><span class="ext-name">' + esc(ex) + '</span></label>';
      }).join('');
      $$('#extGrid input[data-ext]').forEach((cb) => {
        cb.onchange = () => {
          const ex = cb.dataset.ext;
          if (cb.checked) hidden.delete(ex); else hidden.add(ex);
          const label = cb.closest('.ext-option');
          if (label) { label.classList.toggle('hidden-ext', !cb.checked); }
          renderExtTabs();
          const vis = g.exts.filter((x) => !hidden.has(x)).length;
          if (summary) summary.textContent = g.label + ' — ' + vis + ' de ' + g.exts.length + ' formato(s) visível(is)';
          persist();
        };
      });
      const allBtn = $('#extAllTab'), noneBtn = $('#extNoneTab');
      if (allBtn) allBtn.onclick = () => { g.exts.forEach((x) => hidden.delete(x)); renderExtTabs(); renderExtGrid(); persist(); };
      if (noneBtn) noneBtn.onclick = () => { g.exts.forEach((x) => hidden.add(x)); renderExtTabs(); renderExtGrid(); persist(); };
    };
    renderExtTabs();
    renderExtGrid();
    const showAll = $('#extShowAll');
    if (showAll) showAll.onclick = () => { hidden.clear(); renderExtTabs(); renderExtGrid(); persist(); toast('Todos os formatos visíveis', 'ok'); };
    const done = $('#extDone');
    if (done) done.onclick = () => { saveChain.finally(() => { closeModal(); }); };
  }

  function menuEdit() {
    const n = U.selection.size;
    const canPaste = !!U.clipboard && U.view !== 'trash' && U.view !== 'network';
    return [
      { label: 'Copiar', icon: 'copy', keys: 'Ctrl+C', disabled: !n, action: () => clipboardAction('copy') },
      { label: 'Recortar', icon: 'cut', keys: 'Ctrl+X', disabled: !n, action: () => clipboardAction('cut') },
      { label: 'Colar em ' + (U.view === 'files' ? 'pasta atual' : 'destino…'), icon: 'paste', keys: 'Ctrl+V', disabled: !canPaste, action: pasteAction },
      { label: 'Duplicar', icon: 'duplicate', keys: 'Ctrl+D', disabled: !n, action: duplicateSelection },
      { separator: true },
      { label: 'Renomear…', icon: 'rename', keys: 'F2', disabled: n !== 1, action: renameSelection },
      { label: 'Excluir duplicados…', icon: 'copy', action: openDuplicatesView },
      { label: 'Excluir cópia (manter 1)', icon: 'delete', disabled: !n, action: deleteCopiesOfSelection },
      { separator: true },
      { label: 'Backup das configurações', icon: 'backup', action: exportTemplateDialog },
      { label: 'Exportar backup…', icon: 'export', action: exportTemplateDialog },
      { label: 'Importar backup…', icon: 'import', action: importTemplateDialog },
      { separator: true },
      { label: 'Mover para a lixeira', icon: 'trash', keys: 'Delete', disabled: !n || U.view === 'trash', action: trashSelection },
      { label: 'Excluir permanentemente', icon: 'delete', keys: 'Shift+Delete', danger: true, disabled: !n, action: deletePermanentSelection },
    ];
  }
  function toggleItem(key, label, prop, iconName) {
    return {
      label: ovLabel(key, label), icon: iconName || 'check',
      checked: !!(U.settings && U.settings[prop]),
      action: () => patchSettings({ [prop]: !U.settings[prop] }),
    };
  }
  function menuView() {
    const st = U.settings || {};
    return [
      { header: 'Painéis' },
      { label: 'Painel esquerdo', icon: 'panel-left', keys: shortcutKeys('toggle-left', 'Alt+F'), checked: !!st.showLeft, action: () => patchSettings({ showLeft: !st.showLeft }) },
      { label: 'Retrair painel esquerdo', icon: 'chevron-left', disabled: !st.showLeft, action: () => patchSettings({ leftCollapsed: !st.leftCollapsed }) },
      { label: 'Painel direito', icon: 'panel-right', keys: shortcutKeys('toggle-right', 'Alt+Y'), checked: !!st.showRight, action: () => patchSettings({ showRight: !st.showRight }) },
      { label: 'Retrair painel direito', icon: 'chevron-right', disabled: !st.showRight, action: () => patchSettings({ rightCollapsed: !st.rightCollapsed }) },
      { label: 'Menu superior', icon: 'menu', keys: shortcutKeys('toggle-menu', 'Alt+M'), checked: !U.menuHidden, action: toggleMenuBar },
      { separator: true },
      { header: 'Arquivos' },
      toggleItem('view.thumbs', 'Miniaturas dos arquivos', 'showThumbnails', 'image'),
      toggleItem('view.names', 'Nomes dos arquivos', 'showNames', 'text'),
      { label: ovLabel('view.both', 'Miniaturas + nomes'), icon: 'both', action: async () => { await patchSettings({ showThumbnails: true, showNames: true }); } },
      toggleItem('view.ext', 'Mostrar extensões de arquivos', 'showExtensions', 'hash'),
      { label: 'Extensões', icon: 'filter', action: () => openExtensionsDialog() },
      toggleItem('view.details', 'Detalhes dos arquivos', 'showDetails', 'list'),
      toggleItem('view.dir', 'Diretório do arquivo', 'showDirectory', 'folder-open'),
      { separator: true },
      toggleItem('view.archive', 'Mostrar arquivos compactados', 'showArchive', 'archive'),
      { label: st.viewMode === 'list' ? 'Exibir como grade' : 'Exibir como lista', icon: st.viewMode === 'list' ? 'grid' : 'list', action: () => patchSettings({ viewMode: st.viewMode === 'list' ? 'grid' : 'list' }) },
      { label: 'Mostrar arquivos ocultos', icon: 'eye', checked: U.showHidden, action: async () => { U.showHidden = !U.showHidden; await reloadCurrent(); renderMenus(); } },
      { separator: true },
      { label: 'Recolher/expandir todos os painéis', icon: 'sliders', action: () => toggleZen() },
    ];
  }
  function hwdecOptions() {
    return (U.env && U.env.hwdecOptions) || [
      { id: 'auto-safe', label: 'Automático (recomendado)' },
      { id: 'vaapi', label: 'VA-API (Intel/AMD)' },
      { id: 'nvdec', label: 'NVDEC (NVIDIA)' },
      { id: 'no', label: 'Desativado — CPU (mais fluido em alguns casos)' },
    ];
  }
  function hwdecLabel(id) {
    if (id === 'auto-safe') return 'Automático';
    if (id === 'no') return 'CPU (desativado)';
    if (id === 'vaapi') return 'VA-API';
    if (id === 'nvdec') return 'NVDEC (NVIDIA)';
    return id || 'Automático';
  }
  async function setHwdec(id) {
    try {
      const res = await rpc('wallpaper.setHwdec', { hwdec: id });
      U.settings.hwdec = id;
      if (id === 'no') U.settings.renderer = 'cpu'; else U.settings.renderer = 'gpu';
      toast(res.message || ('Aceleração: ' + hwdecLabel(id)), res.ok === false ? 'info' : 'ok');
      renderChrome(); renderRight(); renderStatus();
    } catch (e) { toast(e.message, 'error'); }
  }
  function menuSettings() {
    const st = U.settings || {};
    const hwChildren = hwdecOptions().map((o) => ({
      label: o.label, checked: st.hwdec === o.id, icon: o.id === 'no' ? 'cpu' : 'gpu',
      action: () => setHwdec(o.id),
    }));
    hwChildren.push({ separator: true });
    hwChildren.push({ label: 'GPU (aceleração por hardware)', checked: st.renderer !== 'cpu' && st.hwdec !== 'no', icon: 'gpu', action: () => setHwdec(st.hwdec === 'no' ? 'auto-safe' : st.hwdec) });
    hwChildren.push({ label: 'CPU (GPU=0 — mais fluido às vezes)', checked: st.renderer === 'cpu' || st.hwdec === 'no', icon: 'cpu', action: () => setHwdec('no') });
    return [
      { label: 'Aceleração por hardware', icon: 'gpu', children: hwChildren },
      { label: 'Aceleração atual: ' + hwdecLabel(st.hwdec), icon: 'info', disabled: true },
      { separator: true },
      { label: 'Aparência da janela (transparência/blur)…', icon: 'monitor', action: windowAppearanceDialog },
      { label: 'Limite de bateria p/ desativar vídeo…', icon: 'battery', action: batteryDialog },
      { label: 'Pausar vídeo com bateria baixa', icon: 'battery', checked: !!st.pauseOnBattery, action: () => patchSettings({ pauseOnBattery: !st.pauseOnBattery }) },
      { label: 'Pausar vídeo em tela cheia', icon: 'fullscreen', checked: !!st.pauseFullscreen, action: () => patchSettings({ pauseFullscreen: !st.pauseFullscreen }) },
      { label: 'Pausar vídeo com janela maximizada', icon: 'monitor', checked: !!st.pauseMaximized, action: () => patchSettings({ pauseMaximized: !st.pauseMaximized }) },
      { separator: true },
      { label: 'Atalhos…', icon: 'keyboard', keys: shortcutKeys('shortcuts-window', 'Ctrl+Shift+K'), action: openShortcutsWindow },
      { label: 'Atualizações…', icon: 'download', action: openUpdatesDialog },
      { label: 'Instalar/atualizar suporte a vídeo', icon: 'download', action: installVideoSupport },
      { label: 'Ambiente e diagnóstico', icon: 'sliders', action: envDialog },
      { separator: true },
      { label: 'Resetar preferências…', icon: 'refresh', danger: true, action: resetSettingsDialog },
    ];
  }
  function helpItems() {
    return [
      { label: 'Leia-me (README)', icon: 'document', keys: 'F1', action: () => helpDialog('readme') },
      { label: 'Verificar atualizações agora', icon: 'refresh', action: manualCheckUpdates },
      { label: 'Atualizações…', icon: 'download', action: openUpdatesDialog },
      { label: 'Contribuir ↗', icon: 'share', action: () => helpDialog('contribute') },
      { label: 'Sobre o Wallpcore', icon: 'info', action: () => helpDialog('about') },
      { separator: true },
      { label: 'Atalhos de teclado…', icon: 'keyboard', keys: 'Ctrl+Shift+K', action: openShortcutsWindow },
      { label: 'Suporte a vídeo (extensão GNOME)', icon: 'video', action: () => helpDialog('video') },
      { label: 'Rede local / pareamento', icon: 'peers', action: () => helpDialog('network') },
      { label: 'Diagnóstico do sistema', icon: 'sliders', action: envDialog },
    ];
  }
  function shortcutKeys(action, fallback) {
    const list = (U.settings && U.settings.shortcuts) || [];
    const item = list.find((s) => s.action === action);
    return (item && item.keys) || fallback || '';
  }

  function mainMenuItems() {
    const defs = [
      ['menu.file', 'Arquivo', menuFile],
      ['menu.edit', 'Editar', menuEdit],
      ['menu.view', 'Exibir', menuView],
      ['menu.settings', 'Configurações', menuSettings],
    ];
    const out = [];
    defs.forEach(([id, label, fn], i) => {
      if (i) out.push({ separator: true });
      out.push({ header: ovLabel(id, label) });
      try { out.push(...fn()); } catch (e) { out.push({ label: 'Erro: ' + (e.message || String(e)), icon: 'info', disabled: true }); }
    });
    return out;
  }

  function renderMenus() {
    const host = $('#menuItems');
    if (!host) return;
    const defs = [
      { id: 'menu.file', label: 'Arquivo', icon: 'folder', items: menuFile },
      { id: 'menu.edit', label: 'Editar', icon: 'edit', items: menuEdit },
      { id: 'menu.view', label: 'Exibir', icon: 'eye', items: menuView },
      { id: 'menu.settings', label: 'Configurações', icon: 'settings', items: menuSettings },
      { id: 'menu.help', label: 'Ajuda', icon: 'help', items: helpItems },
    ];
    host.innerHTML = '';
    for (const d of defs) {
      const wrap = document.createElement('div');
      wrap.className = 'menu-group';
      const label = ovLabel(d.id, d.label);
      wrap.innerHTML = '<button type="button" class="menu-btn top-menu-btn" data-menu="' + d.id + '" title="' + esc(label) + '" aria-haspopup="menu">' +
        '<span class="ui-icon" style="display:inline-flex">' + ic(ovIcon(d.id, d.icon)) + '</span><span class="ui-text">' + esc(label) + '</span></button>';
      const btn = wrap.querySelector('button');
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggleDropdown(btn, d.items()); });
      btn.addEventListener('contextmenu', (e) => { e.preventDefault(); openCustomizeDialog({ key: d.id, label: label, icon: ovIcon(d.id, d.icon), kind: 'menu' }); });
      btn.addEventListener('mouseenter', () => { if (U.dropdown && U.dropdown.anchor !== btn && U.dropdown.anchor.classList.contains('top-menu-btn')) openDropdown(btn, d.items()); });
      host.appendChild(wrap);
    }
    renderRightControls();
    const brand = $('#brandBtn');
    if (brand) brand.title = 'Wallpcore Manager V1.4';
  }

  function renderRightControls() {
    const st = U.settings || {};
    const searchIcon = $('#searchIcon'); if (searchIcon) searchIcon.innerHTML = ic('search');
    const si = $('#searchInput'); if (si) si.placeholder = 'Pesquisar em ' + (U.dir || '…') + '…';
    const sortLabels = { name: 'Nome', type: 'Tipo', date: 'Data', resolution: 'Resolução', size: 'Tamanho' };
    const sb = $('#sortBtn'); if (sb) {
      sb.innerHTML = '<span class="ui-icon" style="display:inline-flex">' + ic('sort') + '</span><span class="ui-text">' + esc(sortLabels[st.sortBy] || 'Nome') + '</span>';
      sb.title = 'Ordenar por: ' + (sortLabels[st.sortBy] || 'Nome');
    }
    const sd = $('#sortDirBtn'); if (sd) {
      sd.innerHTML = ic(st.sortDir === 'desc' ? 'arrow-up' : 'arrow-down');
      sd.title = st.sortDir === 'desc' ? 'Ordem decrescente' : 'Ordem crescente';
    }
    const themeBtn = $('#themeBtn');
    if (themeBtn) {
      const isLight = st.theme !== 'dark';
      themeBtn.innerHTML = ic(isLight ? 'moon' : 'sun');
      themeBtn.title = isLight ? 'Usar tema escuro' : 'Usar tema claro';
      themeBtn.classList.toggle('active', false);
    }
    const scaleBtn = $('#scaleBtn');
    if (scaleBtn) {
      const pct = Math.round((Number(st.uiScale) || 1) * 100);
      scaleBtn.innerHTML = '<span class="ui-icon" style="display:inline-flex">' + ic('scale') + '</span><span class="ui-text">' + pct + '%</span>';
      scaleBtn.title = 'Escala da interface (' + pct + '%) — clique para aumentar/diminuir';
    }
    const accentBtn = $('#accentBtn');
    if (accentBtn) {
      const curAcc = ACCENTS.find((a) => a[0] === (st.accent || 'red')) || ACCENTS[0];
      accentBtn.innerHTML = ic('palette');
      accentBtn.title = 'Paleta de cores do tema (atual: ' + curAcc[1] + ')';
      accentBtn.style.color = curAcc[2];
      accentBtn.classList.toggle('active', !!st.iconColor);
    }
    const bgBtn = $('#bgColorBtn');
    if (bgBtn) {
      bgBtn.innerHTML = ic('brush-window');
      const hasBg = !!String(st.bgColor || '').trim();
      bgBtn.title = 'Cor de fundo da interface' + (hasBg ? ' (' + st.bgColor + ')' : '');
      bgBtn.classList.toggle('active', hasBg);
      if (hasBg && isValidCssColor(st.bgColor)) bgBtn.style.color = st.bgColor;
      else bgBtn.style.color = '';
    }
    const gear = $('#gearBtn');
    if (gear) {
      gear.innerHTML = ic('settings');
      gear.title = 'Modos de exibição, paleta/tema, escala e ajuda';
    }
    const zo = $('#zoomOutBtn'); if (zo) zo.innerHTML = ic('zoom-out');
    const zi = $('#zoomInBtn'); if (zi) zi.innerHTML = ic('zoom-in');
    const zr = $('#zoomRange'); if (zr) zr.value = String(st.gridSize || 100);
    const zv = $('#zoomValue'); if (zv) zv.textContent = (st.gridSize || 100) + '%';
  }

  function gearMenuItems() {
    const st = U.settings || {};
    const dm = st.displayMode || 'both';
    const curScale = Math.round((Number(st.uiScale) || 1) * 100);
    const scalePresets = [0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.2, 1.3, 1.5];
    return [
      { header: 'Modo de exibição' },
      { label: 'Ícones + textos', icon: 'both', checked: dm === 'both', action: () => patchSettings({ displayMode: 'both' }) },
      { label: 'Somente ícones', icon: 'grid', checked: dm === 'icons', action: () => patchSettings({ displayMode: 'icons' }) },
      { label: 'Somente textos', icon: 'text', checked: dm === 'text', action: () => patchSettings({ displayMode: 'text' }) },
      { label: 'Ícones preenchidos', icon: 'eye', checked: !!st.iconsFilled, action: () => patchSettings({ iconsFilled: !st.iconsFilled }) },
      { separator: true },
      { header: 'Tema e cores' },
      { label: 'Paleta de cores do tema…', icon: 'palette', action: openAccentModal },
      { label: 'Cor dos ícones e botões vetoriais…', icon: 'palette', action: openAccentModal },
      { label: 'Cor de fundo da interface…', icon: 'brush-window', action: openBgColorModal },
      { label: st.theme === 'light' ? 'Usar tema escuro' : 'Usar tema claro', icon: st.theme === 'light' ? 'moon' : 'sun', action: toggleTheme },
      { separator: true },
      { header: 'Escala da interface (' + curScale + '%)' },
      ...scalePresets.map((v) => ({ label: Math.round(v * 100) + '%', icon: 'scale', checked: Math.abs((Number(st.uiScale) || 1) - v) < 0.001, action: () => patchSettings({ uiScale: v }) })),
      { label: 'Aparência da janela (transparência/blur)…', icon: 'monitor', action: windowAppearanceDialog },
      { separator: true },
      { header: 'Ajuda' },
      { label: 'Abrir menu de ajuda', icon: 'help', children: helpItems() },
      { label: 'Atalhos de teclado…', icon: 'keyboard', keys: shortcutKeys('shortcuts-window', 'Ctrl+Shift+K'), action: openShortcutsWindow },
    ];
  }

  async function toggleTheme() {
    const cur = (U.settings && U.settings.theme) === 'light' ? 'light' : 'dark';
    const next = cur === 'light' ? 'dark' : 'light';
    try {
      await patchSettings({ theme: next });
      toast(next === 'light' ? 'Tema claro ativado' : 'Tema escuro ativado', 'info');
    } catch (e) { toast(e.message || String(e), 'error'); }
  }

  async function toggleMenuBar() {
    U.menuHidden = !U.menuHidden;
    document.body.classList.toggle('menu-floating', U.menuHidden);
    applyVisualSettings();
    renderMenus();
  }
  function toggleZen() {
    patchSettings({ showLeft: !(U.settings.showLeft || U.settings.showRight), showRight: !(U.settings.showLeft || U.settings.showRight), leftCollapsed: false, rightCollapsed: false });
  }

  function bindMenuEvents() {
    const map = {
      sortBtn: () => {
        const labels = { name: 'Nome', type: 'Tipo', date: 'Data', resolution: 'Resolução', size: 'Tamanho' };
        const icons = { name: 'text', type: 'filter', date: 'clock', resolution: 'monitor', size: 'hash' };
        const st = U.settings || {};
        return Object.keys(labels).map((id) => ({
          label: labels[id], icon: icons[id], checked: st.sortBy === id,
          action: async () => { await patchSettings({ sortBy: id }); await reloadCurrent(true); },
        }));
      },
      sortDirBtn: () => [],
      scaleBtn: () => {
        const cur = Number(U.settings.uiScale) || 1;
        const presets = [0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.2, 1.3, 1.5];
        return [
          { header: 'Escala da interface (' + Math.round(cur * 100) + '%)' },
          ...presets.map((v) => ({ label: Math.round(v * 100) + '%', icon: 'scale', checked: Math.abs(cur - v) < 0.001, action: () => patchSettings({ uiScale: v }) })),
          { separator: true },
          { label: 'Aparência da janela (transparência/blur)…', icon: 'monitor', action: windowAppearanceDialog },
        ];
      },
      gearBtn: () => gearMenuItems(),
      updateBtn: () => updateMenuItems(),
    };
    for (const [id, items] of Object.entries(map)) {
      const el = $('#' + id);
      if (!el) continue;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        if (id === 'sortDirBtn') {
          const dir = (U.settings.sortDir || 'asc') === 'asc' ? 'desc' : 'asc';
          patchSettings({ sortDir: dir }).then(() => reloadCurrent(true));
          return;
        }
        toggleDropdown(el, typeof items === 'function' ? items() : items);
      });
    }
    const themeBtnEl = $('#themeBtn');
    if (themeBtnEl) themeBtnEl.addEventListener('click', (e) => { e.stopPropagation(); closeDropdown(); toggleTheme(); });
    const accentBtnEl = $('#accentBtn');
    if (accentBtnEl) accentBtnEl.addEventListener('click', (e) => { e.stopPropagation(); closeDropdown(); openAccentModal(); });
    const bgColorBtnEl = $('#bgColorBtn');
    if (bgColorBtnEl) bgColorBtnEl.addEventListener('click', (e) => { e.stopPropagation(); closeDropdown(); openBgColorModal(); });
    const gearBtnEl = $('#gearBtn');
    if (gearBtnEl) gearBtnEl.addEventListener('contextmenu', (e) => { e.preventDefault(); openCustomizeDialog({ key: 'menu.gear', label: 'Engrenagem (exibição, tema, escala e ajuda)', icon: 'settings', kind: 'menu' }); });
    const searchWrap = $('.search-wrap');
    if (searchWrap) searchWrap.addEventListener('click', () => { const inp = $('#searchInput'); if (inp) inp.focus(); });
    // O logotipo/nome "Wallpcore" não abre menu ao clicar (itens rápidos ficam no botão único de opções).
    $('#searchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runSearch();
      if (e.key === 'Escape') { e.currentTarget.value = ''; if (U.view === 'search') { restoreFromSearch(); } e.currentTarget.blur(); }
    });
    $('#zoomRange').addEventListener('input', (e) => {
      const v = Math.max(60, Math.min(200, Number(e.target.value) || 100));
      if (U.settings) U.settings.gridSize = v;
      document.documentElement.style.setProperty('--zoom-scale', (v / 100).toFixed(2));
      const g = $('#grid'); if (g) g.style.setProperty('--card-size', (v / 100 * 9.6).toFixed(2) + 'rem');
      const zv = $('#zoomValue'); if (zv) zv.textContent = v + '%';
    });
    $('#zoomRange').addEventListener('change', (e) => {
      const v = Math.max(60, Math.min(200, Number(e.target.value) || 100));
      if (U.settings) U.settings.gridSize = v;
      patchSettings({ gridSize: v }, { silent: true }).then(() => { renderMenus(); updateTabsActions(); }).catch((err) => toast(err.message || String(err), 'error'));
    });
    $('#zoomInBtn').addEventListener('click', () => stepZoom(10));
    $('#zoomOutBtn').addEventListener('click', () => stepZoom(-10));
    // Roda do mouse sobre a área de arquivos: para frente (deltaY<0) aumenta o tamanho; para trás (deltaY>0) diminui.
    let wheelAcc = 0, wheelTimer = null;
    const contentEl = $('#content');
    if (contentEl) contentEl.addEventListener('wheel', (e) => {
      if (e.ctrlKey) return;
      if (!['files', 'category', 'search'].includes(U.view)) return;
      e.preventDefault();
      wheelAcc += e.deltaY;
      if (wheelTimer) clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => { wheelAcc = 0; }, 140);
      if (Math.abs(wheelAcc) < 24) return;
      const dir = wheelAcc < 0 ? 1 : -1;
      wheelAcc = 0;
      stepZoom(dir * 10);
    }, { passive: false });
  }
  function stepZoom(delta) {
    if (!U.settings) return;
    const cur = Math.max(60, Math.min(200, Number(U.settings.gridSize) || 100));
    const v = Math.max(60, Math.min(200, cur + delta));
    if (v === cur) return;
    U.settings.gridSize = v;
    applyVisualSettings();
    updateTabsActions();
    if (U.timers.zoom) clearTimeout(U.timers.zoom);
    U.timers.zoom = setTimeout(() => {
      patchSettings({ gridSize: v }, { silent: true }).then(() => renderMenus()).catch((err) => toast(err.message || String(err), 'error'));
    }, 120);
  }

  // ------------------------------------------------------------------ PAINEL ESQUERDO
  async function loadLeftData(opts) {
    const jobs = [];
    jobs.push(rpc('storages.list').then((r) => { U.storage = r.storages || []; U.storageSig = JSON.stringify(U.storage); }).catch(() => {}));
    jobs.push(rpc('places.list').then((r) => { U.places = r.places || []; if (r.home) U.home = r.home; }).catch(() => {}));
    jobs.push(rpc('trash.list').then((r) => { U.trash = r.items || []; }).catch(() => {}));
    jobs.push(rpc('network.status').then((r) => { U.netStatus = r; }).catch(() => {}));
    jobs.push(rpc('network.peers').then((r) => { U.peers = r.peers || []; }).catch(() => {}));
    jobs.push(rpc('cloud.accounts').then((r) => { U.cloudAccounts = r.accounts || []; U.cloudInfo = r; }).catch((e) => {
      U.cloudAccounts = [];
      U.cloudInfo = { rcloneAvailable: false, rcloneMessage: (e && e.message) || 'Não foi possível consultar as contas na nuvem.' };
    }));
    await Promise.all(jobs);
    renderLeft();
    renderStatus();
    refreshCategoryCounts();
    if (opts && opts.onlyLeft !== false && U.view !== 'files' && U.view !== 'category' && U.view !== 'search') { /* nada */ }
  }

  async function pollStorages() {
    if (document.hidden) return false;
    try {
      const r = await rpc('storages.list');
      const next = r.storages || [];
      const sig = JSON.stringify(next);
      if (sig === U.storageSig) return false;
      const prev = U.storage || [];
      const had = U.storageSig != null;
      U.storage = next;
      U.storageSig = sig;
      renderLeft();
      if (had) {
        const added = next.find((x) => !prev.some((p) => p.name === x.name && p.uri === x.uri && p.mount === x.mount));
        if (added) toast('Armazenamento detectado: ' + (added.label || added.name), 'ok');
      }
      return true;
    } catch (_) { return false; }
  }

  function renderLeft() {
    const host = $('#leftBody');
    if (!host) return;
    const st = U.settings || {};
    host.innerHTML = '';

    // 1. Armazenamentos
    host.appendChild(sideSection('storages', 'left.storages', 'disk', 'Armazenamentos', U.storage.length, () => {
      if (!U.storage.length) return '<div class="side-empty">Nenhum armazenamento detectado.</div>';
      return U.storage.map((s) => {
        const isPhone = s.kind === 'mtp' || s.kind === 'phone';
        const kindIcon = isPhone ? 'phone' : s.kind === 'usb' ? 'usb' : s.kind === 'sdcard' ? 'sdcard' : s.kind === 'nvme' ? 'nvme' : s.kind === 'ssd' ? 'ssd' : s.kind === 'hdd' ? 'hdd' : 'disk';
        const pct = s.size > 0 ? Math.min(100, Math.round((s.used / s.size) * 100)) : 0;
        const title = s.label || s.name || s.mount;
        const active = U.view === 'files' && U.dir === s.mount ? ' active' : '';
        const detail = isPhone
          ? (s.mount ? (s.model || 'USB / MTP') : 'Toque para montar (MTP)')
          : ((s.model || s.kind || '').slice(0, 28) || s.name) + (s.size > 0 ? ' · ' + humanSize(s.size) : '');
        const tip = (s.model || s.name) + ' · ' + (s.mount || s.uri || '') + ' · ' + (s.fstype || '');
        return '<div class="side-item' + active + '" data-side="storage" data-path="' + esc(s.mount || '') + '" data-name="' + esc(title) + '" data-storage-kind="' + esc(s.kind || '') + '" data-uri="' + esc(s.uri || '') + '" data-mounted="' + (s.mount ? '1' : '0') + '" title="' + esc(tip) + '">' +
          ovIconHtml('storage.' + (s.name || s.mount || title), kindIcon) +
          '<span class="side-text"><span class="side-label">' + esc(title) + '</span><span class="side-detail">' + esc(detail) + '</span>' +
          (isPhone ? '' : '<span class="usage-bar"><span class="usage-fill" style="width:' + pct + '%"></span></span>') + '</span>' +
          '<button class="mini-btn side-more" data-more="storage" title="Opções">' + ic('more') + '</button></div>';
      }).join('');
    }));

    // 2. Locais rápidos
    const localPlaces = U.places.filter((p) => p.kind !== 'storage');
    host.appendChild(sideSection('places', 'left.places', 'home', 'Locais', localPlaces.length, () => {
      if (!localPlaces.length) return '<div class="side-empty">Nenhum local disponível.</div>';
      return localPlaces.map((p) => {
        const active = U.view === 'files' && U.dir === p.path ? ' active' : '';
        return '<div class="side-item' + active + '" data-side="place" data-place-id="' + esc(p.id) + '" data-path="' + esc(p.path) + '" data-name="' + esc(p.label) + '" title="' + esc(p.path) + '">' +
          ovIconHtml('place.' + p.id, p.icon || 'folder') +
          '<span class="side-text"><span class="side-label">' + esc(ovLabel('place.' + p.id, p.label)) + '</span>' + (p.detail ? '<span class="side-detail">' + esc(p.detail) + '</span>' : '') + '</span>' +
          '<button class="mini-btn side-more" data-more="place" title="Opções">' + ic('more') + '</button></div>';
      }).join('');
    }));

    // 3. Lixeira
    host.appendChild(sideSection('trash', 'left.trash', 'trash', 'Lixeira', U.trash.length, () => {
      const active = U.view === 'trash' ? ' active' : '';
      const size = U.trash.reduce((a, t) => a + (t.size || 0), 0);
      return '<div class="side-item' + active + '" data-side="trash" data-ctx="trash" title="Lixeira (clique com o botão direito para gerenciar)">' + ovIconHtml('left.trash.item', 'trash') +
        '<span class="side-text"><span class="side-label">' + esc(ovLabel('left.trash.item', 'Itens excluídos')) + '</span><span class="side-detail">' + (U.trash.length ? U.trash.length + ' item(ns) · ' + humanSize(size) : 'Vazia') + '</span></span>' +
        '<button class="mini-btn side-more" data-more="trash" title="Gerenciar lixeira">' + ic('more') + '</button></div>';
    }));

    // 4. Rede local (P2P — cada instância é par)
    const peersHtml = [];
    const net = U.netStatus;
    peersHtml.push('<div class="side-item' + (U.view === 'network' && !U.netSelectedPeer ? ' active' : '') + '" data-side="device" title="Este dispositivo na rede local">' +
      ovIconHtml('net.device', 'server') +
      '<span class="side-text"><span class="side-label">' + esc(ovLabel('net.device', 'Dispositivo')) + '</span><span class="side-detail">' + (net ? esc(net.name) + ' · :' + net.port + (net.passwordRequired ? ' · com senha' : ' · aberto') : 'Verificando…') + '</span></span></div>');
    for (const p of U.peers) {
      const pIcon = p.sameDevice ? 'phone' : 'peers';
      peersHtml.push('<div class="side-item" data-side="peer" data-peer-id="' + esc(p.id) + '" title="' + esc(p.name + ' · ' + p.host + ':' + p.port) + '">' +
        ic(pIcon) +
        '<span class="side-text"><span class="side-label">' + esc(p.name) + (p.paired ? ' <span class="tag ok">pareado</span>' : '') + '</span><span class="side-detail">' + esc(p.host) + ':' + p.port + (p.passwordRequired ? ' · protegido' : '') + '</span></span>' +
        '<button class="mini-btn side-more" data-more="peer" title="Opções do par">' + ic('more') + '</button></div>');
    }
    for (const [id, label, icon, proto] of [['ftp', 'FTP', 'ftp', 'ftp'], ['smb', 'SMB', 'smb', 'smb'], ['webdav', 'WebDAV', 'webdav', 'webdav']]) {
      const custom = (st.leftItems || []).filter((it) => it.kind === 'network' && it.protocol === proto && it.visible !== false);
      for (const c of custom) {
        const key = 'side.' + c.id;
        peersHtml.push('<div class="side-item" data-side="custom" data-side-id="' + esc(c.id) + '" data-protocol="' + esc(c.protocol) + '" data-target="' + esc(c.target) + '" data-label="' + esc(c.label) + '" title="' + esc(c.target) + '">' +
          ovIconHtml(key, c.icon || icon) + '<span class="side-text"><span class="side-label">' + esc(ovLabel(key, c.label)) + '</span><span class="side-detail">' + esc(c.target || c.detail || label) + '</span></span>' +
          '<button class="mini-btn side-more" data-more="custom" title="Opções">' + ic('more') + '</button></div>');
      }
      peersHtml.push('<div class="side-item" data-side="protocol" data-protocol="' + proto + '" title="Abrir conexão ' + label + ' (gvfs / aplicativo padrão)">' +
        ovIconHtml('net.' + id, icon) +
        '<span class="side-text"><span class="side-label">' + esc(ovLabel('net.' + id, label)) + '</span><span class="side-detail">' + (custom.length ? custom.length + ' conexão(ões) salva(s)' : 'Conectar…') + '</span></span></div>');
    }
    peersHtml.push('<div class="side-item" data-side="netcreate" title="Criar conexão de rede personalizada">' + ovIconHtml('net.create', 'plus') +
      '<span class="side-text"><span class="side-label">' + esc(ovLabel('net.create', 'Criar…')) + '</span><span class="side-detail">FTP, SMB, WebDAV ou par por IP</span></span></div>');
    host.appendChild(sideSection('network', 'left.network', 'network', 'Rede local', U.peers.length, () => peersHtml.join('')));

    // 5. Nuvem
    host.appendChild(sideSection('cloud', 'left.cloud', 'cloud', 'Nuvem', U.cloudAccounts.length, () => {
      const out = [];
      const info = U.cloudInfo || {};
      if (U.cloudAccounts.length) {
        for (const acc of U.cloudAccounts) {
          const active = U.view === 'files' && acc.mounted && acc.mountPath && U.dir === acc.mountPath ? ' active' : '';
          const busy = !!(U.cloudBusy && U.cloudBusy[acc.id]);
          const label = acc.label || acc.providerLabel || 'Conta';
          const detail = busy ? 'montando…' : cloudDetailText(acc);
          const tag = acc.mounted ? ' <span class="tag ok">montada</span>' : (!acc.supported ? ' <span class="tag">indisponível</span>' : '');
          const title = [acc.providerLabel || acc.provider, acc.email, acc.mounted ? 'Montada em ' + acc.mountPath : 'Desmontada', acc.note].filter(Boolean).join(' · ');
          out.push('<div class="side-item' + active + (busy ? ' cloud-busy' : '') + '" data-side="cloud-account" data-cloud-id="' + esc(acc.id) + '" data-provider="' + esc(acc.provider || 'cloud') + '" data-mounted="' + (acc.mounted ? '1' : '0') + '" data-path="' + esc(acc.mounted ? (acc.mountPath || '') : '') + '" title="' + esc(title) + '">' +
            ic(cloudProviderIcon(acc.provider)) +
            '<span class="side-text"><span class="side-label">' + esc(label) + tag + '</span><span class="side-detail">' + esc(detail) + '</span></span>' +
            '<button class="mini-btn side-more" data-more="cloud-account" title="Opções">' + ic('more') + '</button></div>');
        }
      } else {
        out.push('<div class="side-empty">' + (info.rcloneAvailable === false ? 'Nenhuma conta disponível. O componente rclone não está acessível.' : 'Nenhuma conta na nuvem conectada ainda.') + '</div>');
      }
      if (info.rcloneAvailable === false && info.rcloneMessage && U.cloudAccounts.length === 0) {
        out.push('<div class="side-empty">' + esc(info.rcloneMessage) + '</div>');
      }
      out.push('<div class="side-item" data-side="cloudadd" title="Conectar Google Drive, OneDrive, Dropbox, Nextcloud ou WebDAV">' +
        ic('plus') + '<span class="side-text"><span class="side-label">Adicionar conta na nuvem…</span><span class="side-detail">Google Drive, OneDrive, Dropbox, Nextcloud/WebDAV</span></span></div>');
      for (const c of (st.leftItems || []).filter((it) => it.kind === 'cloud' && it.visible !== false)) {
        const key = 'side.' + c.id;
        out.push('<div class="side-item" data-side="custom" data-side-id="' + esc(c.id) + '" data-protocol="cloud" data-target="' + esc(c.target) + '" data-label="' + esc(c.label) + '" title="' + esc(c.target) + '">' +
          ovIconHtml(key, c.icon || 'cloud') + '<span class="side-text"><span class="side-label">' + esc(ovLabel(key, c.label)) + '</span><span class="side-detail">' + esc(c.target) + '</span></span>' +
          '<button class="mini-btn side-more" data-more="custom" title="Opções">' + ic('more') + '</button></div>');
      }
      return out.join('');
    }));

    // 6. Pastas adicionadas / personalizadas
    const folders = (st.folders || []).filter(Boolean);
    host.appendChild(sideSection('folders', 'left.folders', 'star', 'Pastas adicionadas', folders.length, () => {
      if (!folders.length) return '<div class="side-empty">Use "Adicionar pasta" para fixar pastas aqui.</div>';
      return folders.map((f, idx) => {
        const key = 'folder.' + f;
        const active = U.view === 'files' && U.dir === f ? ' active' : '';
        return '<div class="side-item' + active + '" data-side="folder" data-path="' + esc(f) + '" data-index="' + idx + '" title="' + esc(f) + '">' +
          ovIconHtml(key, 'folder') + '<span class="side-text"><span class="side-label">' + esc(ovLabel(key, baseName(f) || f)) + '</span><span class="side-detail">' + esc(f) + '</span></span>' +
          '<button class="mini-btn side-more" data-more="folder" title="Opções">' + ic('more') + '</button></div>';
      }).join('');
    }));

    // Botão de expandir no topo da lista de ícones (visível só quando o painel está retraído/oculto)
    const railBtn = document.createElement('button');
    railBtn.type = 'button';
    railBtn.className = 'btn ghost-btn rail-expand-btn';
    railBtn.dataset.expandPanel = 'left';
    railBtn.title = 'Expandir/mostrar painel esquerdo';
    railBtn.innerHTML = ic('chevron-right') + '<span class="ui-text">Expandir painel</span>';
    host.insertBefore(railBtn, host.firstChild);

    // Rodapé do painel (Pasta, Template, Importar — também no menu Arquivo)
    const f = (id, iconName, label, title) => {
      const b = $('#' + id);
      if (b) { b.innerHTML = '<span class="ui-icon" style="display:inline-flex">' + ic(iconName) + '</span><span class="ui-text">' + esc(label) + '</span>'; b.title = title; }
    };
    f('addFolderSideBtn', 'folder', 'Pasta', 'Adicionar pasta aos acessos');
    f('exportTplBtn', 'export', 'Template', 'Exportar template');
    f('importTplBtn', 'import', 'Importar', 'Importar template');
    $('#leftPanelIcon').innerHTML = ovIconHtml('left.title.icon', 'panel-left');
    $('#leftPanelTitle').textContent = ovLabel('left.title', 'Acessos gerais');
    const lbl = $('#collapseLeftBtn');
    if (lbl) lbl.innerHTML = ic((st.showLeft && !st.leftCollapsed) ? 'chevron-left' : 'chevron-right');
  }

  function sideSection(id, key, iconName, label, badge, bodyFn) {
    // Todas as seções iniciam recolhidas em toda inicialização (estado só em memória).
    const collapsed = U.sidebarSections[id] !== false;
    const sec = document.createElement('div');
    sec.className = 'side-section' + (collapsed ? ' collapsed' : '');
    sec.dataset.section = id;
    let body;
    try { body = bodyFn(); } catch (e) { body = '<div class="side-empty">' + esc(e.message || String(e)) + '</div>'; }
    sec.innerHTML = '<button type="button" class="side-section-head" data-toggle="' + id + '" title="Clique para expandir/recolher · botão direito para personalizar">' +
      ic('chevron-down', 'sec-chevron') + iconSpan(key, iconName, 'sec-icon') +
      '<span class="ui-text" style="flex:1;overflow:hidden;text-overflow:ellipsis">' + esc(ovLabel(key, label)) + '</span>' +
      (badge ? '<span class="sec-badge">' + badge + '</span>' : '') + '</button>' +
      '<div class="side-section-body">' + body + '</div>';
    return sec;
  }

  function bindLeftEvents() {
    const host = $('#leftBody');
    host.addEventListener('click', (e) => {
      const more = e.target.closest('.side-more');
      const head = e.target.closest('.side-section-head');
      if (head) {
        const id = head.dataset.toggle;
        const sec = head.closest('.side-section');
        sec.classList.toggle('collapsed');
        U.sidebarSections[id] = sec.classList.contains('collapsed');
        return;
      }
      const item = e.target.closest('.side-item');
      if (!item) return;
      e.stopPropagation();
      if (more) { e.preventDefault(); openSideContext(item, more); return; }
      handleSideActivate(item, e);
    });
    host.addEventListener('contextmenu', (e) => {
      const head = e.target.closest('.side-section-head');
      if (head) {
        e.preventDefault();
        const sec = head.closest('.side-section');
        const keyMap = { storages: ['left.storages', 'disk', 'Armazenamentos'], places: ['left.places', 'home', 'Locais'], trash: ['left.trash', 'trash', 'Lixeira'], network: ['left.network', 'network', 'Rede local'], cloud: ['left.cloud', 'cloud', 'Nuvem'], folders: ['left.folders', 'star', 'Pastas adicionadas'] };
        const info = keyMap[sec.dataset.section] || ['left.' + sec.dataset.section, 'folder', sec.dataset.section];
        openCustomizeDialog({ key: info[0], label: info[2], icon: info[1], kind: 'section' });
        return;
      }
      const item = e.target.closest('.side-item');
      if (item) { e.preventDefault(); openSideContext(item, item.querySelector('.side-more') || item, e); }
    });
    host.addEventListener('dblclick', (e) => {
      const item = e.target.closest('.side-item');
      const head = e.target.closest('.side-section-head');
      if (item && !e.target.closest('.side-more') && !head) openSideContext(item, item.querySelector('.side-more') || item, e);
    });
  }

  async function handleSideActivate(item, e) {
    const kind = item.dataset.side;
    if (kind === 'storage') {
      const storageKind = item.dataset.storageKind || '';
      const path = item.dataset.path || '';
      if ((storageKind === 'mtp' || storageKind === 'phone') && !item.dataset.mounted) {
        const uri = item.dataset.uri || '';
        if (!uri) { toast('Dispositivo sem informações para montagem', 'error'); return; }
        setStatusFlash('Montando dispositivo…');
        try {
          const r = await rpc('storage.mount', { uri });
          toast(r.message || 'Dispositivo montado', 'ok');
          const refreshed = await rpc('storages.list').catch(() => null);
          if (refreshed && refreshed.storages) { U.storage = refreshed.storages; U.storageSig = JSON.stringify(U.storage); renderLeft(); }
          const st = U.storage.find((x) => x.uri === uri || (x.mount && x.mount === (r.path || '')));
          const target = (r.path || (st && st.mount) || '');
          if (target) await navigateTo(target);
          else toast('Dispositivo montado, mas a pasta não foi encontrada', 'error');
        } catch (err) { toast(err.message || String(err), 'error'); }
        finally { setStatusFlash(''); }
        return;
      }
      if (!path) { toast('Dispositivo não está montado', 'info'); return; }
      navigateTo(path);
      return;
    }
    if (kind === 'place' || kind === 'folder') {
      navigateTo(item.dataset.path);
    } else if (kind === 'trash') {
      openTrashView();
    } else if (kind === 'device') {
      U.view = 'network'; U.netSelectedPeer = null; U.netBrowse = null; renderTabs(); renderLeft(); loadNetwork(); renderLeft();
    } else if (kind === 'peer') {
      const p = U.peers.find((x) => x.id === item.dataset.peerId);
      if (p) openPeerView(p);
    } else if (kind === 'protocol') {
      const proto = item.dataset.protocol;
      openProtocolDialog(proto);
    } else if (kind === 'netcreate') {
      openCreateConnectionDialog();
    } else if (kind === 'cloudadd') {
      openCloudAddDialog();
    } else if (kind === 'cloud-account') {
      const acc = cloudAccountById(item.dataset.cloudId);
      if (!acc) { refreshCloudAccounts().then(() => toast('Lista de contas atualizada', 'info')); return; }
      if (!acc.canMount) { cloudUnsupportedDialog(acc); return; }
      if (acc.mounted && acc.mountPath) { navigateTo(acc.mountPath); return; }
      mountCloudAccount(acc);
    } else if (kind === 'custom') {
      openCustomTarget(item.dataset.sideId);
    }
  }

  function openSideContext(item, anchor, mouseEvent) {
    const kind = item.dataset.side;
    let items = [];
    const path = item.dataset.path || '';
    const name = item.dataset.name || baseName(path);
    const placeObj = kind === 'place' ? U.places.find((p) => p.id === item.dataset.placeId) : null;
    const cloudLabelMap = { cloud: 'Nuvem', gdrive: 'Google Drive', onedrive: 'OneDrive', dropbox: 'Dropbox', nextcloud: 'Nextcloud', webdav: 'WebDAV' };
    const sideKey = {
      storage: ['left.storages', 'disk', 'Armazenamentos'], place: ['place.' + (item.dataset.placeId || ''), (placeObj && placeObj.icon) || 'folder', (placeObj && placeObj.label) || name], trash: ['left.trash.item', 'trash', 'Itens excluídos'],
      device: ['net.device', 'server', 'Dispositivo'], protocol: ['net.' + item.dataset.protocol, item.dataset.protocol, (item.dataset.protocol || '').toUpperCase()],
      netcreate: ['net.create', 'plus', 'Criar…'], cloud: ['cloud.' + (item.dataset.cloud || 'cloud'), 'cloud', cloudLabelMap[item.dataset.cloud] || item.dataset.cloud || 'Nuvem'], folder: ['folder.' + path, 'folder', name],
      custom: ['side.' + item.dataset.sideId, 'folder', item.dataset.label || ''],
    }[kind] || ['left.item', 'folder', name];

    if (kind === 'storage' && !path) {
      items = [
        { label: 'Montar e abrir dispositivo', icon: 'phone', action: () => handleSideActivate(item) },
        { label: 'Atualizar lista de armazenamentos', icon: 'refresh', action: () => pollStorages().then((changed) => { if (!changed) renderLeft(); }) },
      ];
    } else if (kind === 'storage' || kind === 'place' || kind === 'folder') {
      items = [
        { label: 'Abrir', icon: 'folder-open', action: () => navigateTo(path) },
        { label: 'Abrir em nova aba do sistema', icon: 'open', action: () => rpc('file.open', { path }) },
        { label: 'Abrir no terminal', icon: 'terminal', action: () => rpc('file.openTerminal', { path }).catch((err) => toast(err.message, 'error')) },
        { label: 'Definir como pasta do Wallpaper (usar nos slideshow)', icon: 'image', action: () => addToSlideshowFolders(path) },
        { separator: true },
        { label: 'Renomear ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key: sideKey[0], label: sideKey[2], icon: sideKey[1], kind }) },
        { label: 'Copiar caminho', icon: 'copy', action: () => copyText(path) },
      ];
      if (kind === 'folder') items.push({ label: 'Remover dos acessos', icon: 'close', danger: true, action: () => removeFolderShortcut(Number(item.dataset.index), path) });
    } else if (kind === 'trash') {
      items = [
        { label: 'Abrir lixeira', icon: 'trash', action: openTrashView },
        { label: 'Esvaziar lixeira', icon: 'delete', danger: true, disabled: !U.trash.length, action: emptyTrashDialog },
        { label: 'Restaurar todos os itens', icon: 'refresh', disabled: !U.trash.length, action: restoreAllTrash },
        { separator: true },
        { label: 'Mostrar pasta física da lixeira', icon: 'folder-open', action: () => rpc('file.open', { path: U.home + '/.local/share/Trash/files' }).catch((e) => toast(e.message, 'error')) },
        { label: 'Renomear ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key: 'left.trash.item', label: 'Itens excluídos', icon: 'trash', kind: 'item' }) },
      ];
    } else if (kind === 'peer') {
      const p = U.peers.find((x) => x.id === item.dataset.peerId);
      if (p) {
        items = [
          { label: p.paired ? 'Abrir arquivos do par' : 'Parear…', icon: p.paired ? 'folder-open' : 'key', action: () => p.paired ? openPeerView(p) : openPairDialog(p) },
          { label: 'Parear / trocar senha', icon: 'lock', action: () => openPairDialog(p, true) },
          { label: 'Sincronizar pasta do par…', icon: 'sync', disabled: !p.paired, action: () => openSyncDialog(p) },
          { label: 'Enviar arquivos da seleção…', icon: 'send', disabled: !p.paired, action: () => openUploadDialog(p) },
          { separator: true },
          { label: 'Copiar endereço', icon: 'copy', action: () => copyText('http://' + p.host + ':' + p.port) },
          { label: 'Desparear / esquecer', icon: 'close', danger: true, action: () => forgetPeer(p) },
        ];
      }
    } else if (kind === 'protocol') {
      const proto = item.dataset.protocol;
      items = [
        { label: 'Como criar', icon: 'help', children: [
          { label: 'Passo a passo', icon: 'help', action: () => openConnectionTutorial(proto) },
          { label: 'Tutorial de FTP', icon: 'ftp', action: () => openConnectionTutorial('ftp') },
        ].filter((x, i, arr) => i === 0 || proto !== 'ftp') },
        { label: 'Nova conexão ' + proto.toUpperCase() + '…', icon: proto, action: () => openProtocolDialog(proto) },
        { label: 'Renomear ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key: sideKey[0], label: sideKey[2], icon: sideKey[1], kind: 'item' }) },
      ];
    } else if (kind === 'netcreate') {
      items = [
        { label: 'Como criar', icon: 'help', children: [
          { label: 'Passo a passo — FTP', icon: 'ftp', action: () => openConnectionTutorial('ftp') },
          { label: 'Passo a passo — SMB', icon: 'smb', action: () => openConnectionTutorial('smb') },
          { label: 'Passo a passo — WebDAV', icon: 'webdav', action: () => openConnectionTutorial('webdav') },
          { label: 'Passo a passo — Par Wallpcore', icon: 'peers', action: () => openConnectionTutorial('peer') },
        ] },
        { label: 'Criar conexão…', icon: 'plus', action: () => handleSideActivate(item, {}) },
        { label: 'Renomear ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key: sideKey[0], label: sideKey[2], icon: sideKey[1], kind: 'item' }) },
      ];
    } else if (kind === 'custom') {
      const c = (U.settings.leftItems || []).find((x) => x.id === item.dataset.sideId);
      items = [
        { label: 'Abrir conexão', icon: 'open', action: () => openCustomTarget(item.dataset.sideId) },
        { label: 'Renomear ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key: sideKey[0], label: sideKey[2], icon: sideKey[1], kind: 'item' }) },
        { label: 'Editar conexão…', icon: 'sliders', disabled: !c, action: () => c && openCustomTargetDialog(c) },
        { separator: true },
        { label: 'Remover conexão', icon: 'trash', danger: true, action: () => removeSideItem(item.dataset.sideId) },
      ];
    } else if (kind === 'cloud-account') {
      const acc = cloudAccountById(item.dataset.cloudId);
      if (!acc) {
        items = [{ label: 'Atualizar contas da nuvem', icon: 'refresh', action: () => refreshCloudAccounts().then(() => toast('Contas atualizadas', 'ok')) }];
      } else if (!acc.canMount) {
        items = [
          ...(CLOUD_PROVIDERS[acc.provider] ? [{ label: acc.provider === 'gdrive' ? 'Conectar pelo Google Drive (rclone)…' : 'Adicionar conta na nuvem…', icon: 'plus', action: () => openCloudAddDialog(acc.provider) }] : []),
          { label: 'Abrir Contas online do GNOME', icon: 'cloud', action: openOnlineAccounts },
          { label: 'Ver detalhes', icon: 'info', action: () => cloudUnsupportedDialog(acc) },
          { label: 'Atualizar lista', icon: 'refresh', action: () => refreshCloudAccounts().then(() => toast('Contas atualizadas', 'ok')) },
        ];
      } else if (acc.mounted) {
        items = [
          { label: 'Abrir pasta da conta', icon: 'folder-open', action: () => navigateTo(acc.mountPath) },
          { label: 'Desmontar conta', icon: 'close', action: () => unmountCloudAccount(acc) },
          { label: 'Abrir no gerenciador de arquivos do sistema', icon: 'open', action: () => rpc('file.open', { path: acc.mountPath }).catch((e) => toast(e.message || String(e), 'error')) },
          { label: 'Copiar caminho', icon: 'copy', action: () => copyText(acc.mountPath) },
        ];
      } else {
        items = [
          { label: 'Montar e abrir', icon: 'cloud', action: () => mountCloudAccount(acc) },
        ];
      }
      if (acc && acc.canMount) items.push({ label: 'Atualizar lista', icon: 'refresh', action: () => refreshCloudAccounts().then(() => toast('Contas atualizadas', 'ok')) });
      if (acc && acc.backend === 'goa') items.push({ label: 'Abrir Contas online do GNOME', icon: 'cloud', action: openOnlineAccounts });
      items.push({ separator: true });
      if (acc && acc.canRemove) {
        items.push({ label: 'Remover conta da nuvem…', icon: 'trash', danger: true, action: () => removeCloudAccountDialog(acc) });
      } else if (acc) {
        items.push({ label: 'Gerenciar em Contas online…', icon: 'sliders', action: openOnlineAccounts });
      }
    } else if (kind === 'cloudadd') {
      items = [
        { label: 'Adicionar conta na nuvem…', icon: 'plus', action: () => openCloudAddDialog() },
        { label: 'Abrir Contas online do GNOME', icon: 'cloud', action: openOnlineAccounts },
        { label: 'Atualizar contas da nuvem', icon: 'refresh', action: () => refreshCloudAccounts().then(() => toast('Contas atualizadas', 'ok')) },
      ];
    } else if (kind === 'custom') {
      items = [
        { label: kind === 'device' ? 'Abrir rede local' : kind === 'netcreate' ? 'Criar conexão…' : 'Abrir', icon: 'open', action: () => handleSideActivate(item, {}) },
        { label: 'Renomear ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key: sideKey[0], label: sideKey[2], icon: sideKey[1], kind: 'item' }) },
      ];
    }
    items.push({ separator: true }, { label: 'Expandir/recolher todas as seções', icon: 'sliders', action: toggleAllSideSections });
    if (mouseEvent) { e_ctx(mouseEvent, items, anchor); } else { openContextAt(anchor, items); }
  }

  function toggleAllSideSections() {
    const anyOpen = $$('#leftBody .side-section').some((s) => !s.classList.contains('collapsed'));
    $$('#leftBody .side-section').forEach((s) => {
      s.classList.toggle('collapsed', anyOpen);
      U.sidebarSections[s.dataset.section] = anyOpen;
    });
  }

  async function removeFolderShortcut(index, path) {
    const folders = (U.settings.folders || []).slice();
    if (folders[index] !== path) { const i = folders.indexOf(path); if (i >= 0) folders.splice(i, 1); } else folders.splice(index, 1);
    await patchSettings({ folders });
    await loadLeftData();
    if (U.view === 'category' || U.view === 'apps') await reloadCurrent(true);
    toast('Pasta removida dos acessos', 'ok');
  }
  async function addToSlideshowFolders(path) {
    const folders = (U.settings.folders || []).slice();
    if (!folders.includes(path)) folders.push(path);
    await patchSettings({ folders });
    await loadLeftData();
    if (U.view === 'category' || U.view === 'apps') await reloadCurrent(true);
    toast('Pasta fixada: ' + path, 'ok');
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Copiado: ' + text, 'ok'); }
    catch (_) { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); toast('Copiado', 'ok'); } catch (e) { toast('Não foi possível copiar', 'error'); } ta.remove(); }
  }

  // ------------------------------------------------------------------ ABAS / NAVEGAÇÃO
  function renderTabs() {
    const host = $('#tabsLeft') || $('#tabsBar');
    if (!host) return;
    const html = CATS.map((c) => {
      const key = 'tab.' + c.id;
      const active = (U.view === 'category' && U.tab === c.id) || (U.view === 'apps' && c.id === 'apps');
      const count = U.counts[c.cat];
      return '<button type="button" class="lib-tab' + (active ? ' active' : '') + '" data-tab="' + c.id + '" role="tab" aria-selected="' + active + '" title="' + esc(ovLabel(key, c.label)) + ' — arquivos das pastas adicionadas (botão direito para opções)">' +
        '<span class="ui-icon tab-ico">' + ovIconHtml(key, c.icon) + '</span>' +
        '<span class="ui-text">' + esc(ovLabel(key, c.label)) + '</span>' +
        (count !== undefined && count !== null ? '<span class="lib-tab-count">' + count + '</span>' : '') + '</button>';
    }).join('');
    host.innerHTML = html;
    updateTabsActions();
    renderFolderStrip();
  }

  function updateTabsActions() {
    const st = U.settings || {};
    const rb = $('#refreshBtn'); if (rb) { rb.innerHTML = ic('refresh'); rb.title = 'Atualizar pasta (F5)'; }
    const vt = $('#viewToggleBtn');
    if (vt) {
      const isList = st.viewMode === 'list';
      vt.innerHTML = ic(isList ? 'grid' : 'list');
      vt.title = isList ? 'Alternar para grade' : 'Alternar para lista';
      vt.classList.toggle('active', isList);
    }
    const pb = $('#pasteBtn');
    if (pb) {
      const canPaste = !!(U.clipboard && U.clipboard.paths && U.clipboard.paths.length);
      pb.innerHTML = ic('paste');
      pb.title = canPaste ? 'Colar (Ctrl+V)' : 'Colar (Ctrl+V) — nada copiado';
      pb.classList.toggle('active', canPaste);
      pb.disabled = !canPaste;
    }
    const nf = $('#newFolderBtn'); if (nf) { nf.innerHTML = ic('plus'); nf.title = 'Nova pasta (Ctrl+Shift+N)'; }
    const cb = $('#copyBtn');
    if (cb) {
      const n = U.selection.size;
      cb.innerHTML = ic('copy');
      cb.disabled = !n;
      cb.title = n ? ('Copiar ' + (n === 1 ? baseName(Array.from(U.selection)[0]) : n + ' itens selecionados') + ' (Ctrl+C)') : 'Copiar arquivo/pasta (Ctrl+C) — selecione algo';
    }
  }

  function bindTabsEvents() {
    const host = $('#tabsLeft') || $('#tabsBar');
    if (!host) return;
    host.addEventListener('click', (e) => {
      const tab = e.target.closest('.lib-tab');
      if (!tab) return;
      if (tab.dataset.tab === 'apps') { openAppsView(); return; }
      openCategory(tab.dataset.tab);
    });
    host.addEventListener('contextmenu', (e) => {
      const tab = e.target.closest('.lib-tab[data-tab]');
      if (!tab) return;
      e.preventDefault();
      const c = CATS.find((x) => x.id === tab.dataset.tab);
      if (!c) return;
      const key = 'tab.' + c.id;
      showContext(e.clientX, e.clientY, [
        { header: ovLabel(key, c.label) },
        { label: 'Mostrar por pastas', icon: 'folder', checked: !!categoryGrouped(), action: toggleCategoryGrouped },
        { separator: true },
        { label: 'Personalizar ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key, label: c.label, icon: c.icon, kind: 'tab' }) },
      ]);
    });
  }

  // Barra de endereço editável: clique num segmento do caminho (breadcrumb) abre a pasta;
  // clique na área vazia após o último segmento entra em edição (Backspace, Ctrl+C/Ctrl+V e Enter).
  const addrEdit = { active: false, busy: false, seq: 0 };
  function addrCanEdit() { return (U.view === 'files' || U.view === 'category') && !!U.dir; }
  function normalizeAddrPath(raw) {
    const home = normalizeFolderPath(U.home || '/home');
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return home;
    if (s === '~') s = home;
    else if (s.startsWith('~/')) s = home.replace(/\/+$/, '') + s.slice(1);
    if (!s.startsWith('/')) {
      const base = normalizeFolderPath(U.dir || home);
      s = (base === '/' ? '' : base) + '/' + s;
    }
    const segs = [];
    for (const seg of s.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') segs.pop();
      else segs.push(seg);
    }
    return '/' + segs.join('/');
  }
  function startAddrEdit() {
    if (addrEdit.active || !addrCanEdit()) return;
    const area = $('#addrArea'), input = $('#addrInput');
    if (!area || !input) return;
    addrEdit.active = true; addrEdit.busy = false; addrEdit.seq++;
    input.value = U.dir || '';
    area.classList.add('editing');
    input.focus({ preventScroll: true });
    const end = input.value.length;
    try { input.setSelectionRange(end, end); } catch (_) {}
  }
  function stopAddrEdit() {
    if (!addrEdit.active) return;
    addrEdit.active = false; addrEdit.busy = false; addrEdit.seq++;
    const area = $('#addrArea'), input = $('#addrInput');
    if (input) {
      if (document.activeElement === input) input.blur();
      input.value = '';
    }
    if (area) area.classList.remove('editing');
    renderBreadcrumb();
  }
  async function submitAddrEdit() {
    if (!addrEdit.active || addrEdit.busy) return;
    const input = $('#addrInput');
    if (!input) return;
    const target = normalizeAddrPath(input.value);
    const seq = addrEdit.seq;
    addrEdit.busy = true;
    try {
      const res = await rpc('dir.list', { path: target, showHidden: U.showHidden });
      if (!addrEdit.active || seq !== addrEdit.seq) return;
      const dest = (res && res.path) || target;
      stopAddrEdit();
      await openFilesViewTo(dest);
    } catch (e) {
      if (!addrEdit.active || seq !== addrEdit.seq) return;
      addrEdit.busy = false;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      try { input.setSelectionRange(end, end); } catch (_) {}
      toast('Diretório inválido: ' + (e.message || String(e)), 'error');
    }
  }

  function renderBreadcrumb() {
    const el = $('#breadcrumb');
    if (!el) return;
    const crumbBtn = (label, path, current, iconName) => '<button type="button" class="crumb' + (current ? ' current' : '') + '" data-crumb="' + esc(path || '') + '">' + (iconName ? ic(iconName) : '') + esc(label) + '</button>';
    const sep = '<span class="crumb-sep">' + ic('chevron-right') + '</span>';
    if (U.view === 'files' || U.view === 'category') {
      const full = U.dir || '/';
      const home = U.home || '/home';
      let parts;
      if (full === home) parts = [{ label: 'Início', path: home }];
      else if (full.startsWith(home + '/')) {
        parts = [{ label: 'Início', path: home }];
        let acc = home;
        for (const seg of full.slice(home.length + 1).split('/').filter(Boolean)) { acc += '/' + seg; parts.push({ label: seg, path: acc }); }
      } else {
        parts = [{ label: '/', path: '/' }];
        let acc = '';
        for (const seg of full.split('/').filter(Boolean)) { acc += '/' + seg; parts.push({ label: seg, path: acc }); }
      }
      let html = '';
      parts.forEach((p, i) => {
        if (i > 0) html += sep;
        // O botão "Início" já fica ao lado da seta para cima; na barra de endereço o texto basta.
        html += crumbBtn(p.label, p.path, i === parts.length - 1 && U.view === 'files', '');
      });
      if (U.view === 'files' && U.fileTypeFilter) {
        html += '<button type="button" class="filter-chip" id="crumbFilterChip" title="Remover filtro de tipo de arquivo (Esc)">' + ic('filter') + '<span>.' + esc(U.fileTypeFilter) + '</span>' + ic('close') + '</button>';
      }
      if (U.view === 'category') {
        const c = CATS.find((x) => x.id === U.tab);
        const roots = categoryRoots();
        const rootsTag = roots.length === 1 ? 'pasta adicionada' : roots.length + ' pastas adicionadas';
        html += sep + '<span class="tag accent" style="display:inline-flex;align-items:center;gap:.25rem" title="' + esc(roots.join(' · ')) + '">' + (c ? ovIconHtml('tab.' + c.id, c.icon) : ic('filter')) + esc(c ? ovLabel('tab.' + c.id, c.label) : '') + ' — ' + rootsTag + '</span>';
      }
      el.innerHTML = html;
      const chip = $('#crumbFilterChip', el);
      if (chip) chip.onclick = (e) => { e.stopPropagation(); clearFileTypeFilter(); };
    } else {
      const labels = {
        trash: ['trash', 'Lixeira'], apps: ['app', 'Apps — instalar / desinstalar'], duplicates: ['copy', 'Arquivos duplicados'],
        jobs: ['convert', 'Conversões em segundo plano'], search: ['search', 'Resultados da busca'], network: ['network', 'Rede local — pares'],
      };
      const info = labels[U.view] || ['folder', U.view];
      el.innerHTML = '<span class="crumb current" style="display:inline-flex;align-items:center;gap:.35rem">' + ic(info[0]) + esc(info[1]) + '</span>';
    }
    const back = $('#backBtn'); if (back) back.disabled = U.stack.length === 0;
    const fwd = $('#forwardBtn'); if (fwd) fwd.disabled = U.forwardStack.length === 0;
    const down = $('#downBtn'); if (down) down.disabled = !U.viewedDirs.some((d) => d && d !== U.dir);
    const home = $('#homeBtn'); if (home) home.disabled = false;
    const area = $('#addrArea');
    const tail = $('#addrTail');
    const addr = (U.view === 'files' || U.view === 'category') ? (U.dir || '') : '';
    if (area) area.classList.toggle('addr-editable', !!addr);
    if (tail) {
      tail.disabled = false;
      tail.innerHTML = '';
      tail.dataset.addr = addr;
      if (addr) {
        tail.title = 'Clique para editar o endereço (Backspace apaga, Ctrl+C/Ctrl+V e Enter abre a pasta)';
        tail.setAttribute('aria-label', 'Editar endereço: ' + addr);
      } else {
        tail.title = 'Caminho do diretório atual';
        tail.removeAttribute('aria-label');
      }
    }
  }

  function renderFolderStrip() {}
  function clearFileTypeFilter() {
    if (!U.fileTypeFilter) return;
    U.fileTypeFilter = '';
    renderTabs(); renderBreadcrumb(); renderContent();
  }
  function setFileTypeFilter(ext) {
    U.fileTypeFilter = ext || '';
    const needLoad = U.view !== 'files' || !U.listing || U.listing.path !== U.dir;
    U.view = 'files'; U.search.active = false; U.selection.clear();
    renderTabs(); renderBreadcrumb();
    if (needLoad) loadDir(U.dir || U.home, true); else renderContent();
  }

  function setLoading(on) {
    const bar = $('#scanbar');
    if (!bar) return;
    bar.classList.toggle('active', !!on);
    $('#scanbarFill').style.width = on ? '35%' : '0%';
    if (on) setTimeout(() => { const f = $('#scanbarFill'); if (f && bar.classList.contains('active')) f.style.width = '75%'; }, 220);
  }

  // ------------------------------------------------------------------ NAVEGAÇÃO
  function currentHistoryEntry() { return { view: U.view, dir: U.dir, tab: U.tab, peer: U.netSelectedPeer }; }
  async function navigateTo(path, opts) {
    if (!path) return;
    opts = opts || {};
    const prev = U.dir ? currentHistoryEntry() : null;
    const changed = !!(prev && (U.dir !== path || U.view !== 'files'));
    if (!opts.fromHistory) {
      if (changed) {
        U.stack.push(prev);
        if (U.stack.length > 60) U.stack.shift();
      }
      if (!opts.fromDown) U.forwardStack = [];
    }
    if (!opts.fromDown && prev && changed && U.dir) {
      if (U.viewedDirs[U.viewedDirs.length - 1] !== U.dir) U.viewedDirs.push(U.dir);
      if (U.viewedDirs.length > 60) U.viewedDirs.shift();
    }
    U.view = 'files';
    U.search.active = false;
    U.selection.clear();
    U.dir = path;
    if (!opts.keepFilter) U.fileTypeFilter = '';
    renderTabs();
    renderBreadcrumb();
    await loadDir(path);
  }
  async function navigateHome() {
    const home = U.home || '/home';
    if (U.dir === home && U.view === 'files') { await loadDir(home, true); return; }
    await navigateTo(home);
  }
  async function restoreHistoryEntry(prev) {
    if (!prev) return;
    if (prev.view === 'network' && prev.peer) { U.view = 'network'; U.netSelectedPeer = prev.peer; renderTabs(); renderBreadcrumb(); await loadNetwork(); return; }
    if (prev.view === 'trash') { U.dir = prev.dir || U.dir; U.view = 'trash'; U.selection.clear(); renderTabs(); renderBreadcrumb(); renderLeft(); await loadTrash(); return; }
    if (prev.view === 'duplicates') { U.dir = prev.dir || U.dir; U.view = 'duplicates'; renderTabs(); renderBreadcrumb(); renderContent(); if (!U.dupGroups.length) startDuplicateScan(); return; }
    if (prev.view === 'apps') { U.view = 'apps'; U.tab = 'apps'; renderTabs(); renderBreadcrumb(); renderLeft(); await loadApps(); return; }
    if (prev.dir) U.dir = prev.dir;
    U.tab = prev.tab || U.tab;
    U.view = prev.view === 'category' ? 'category' : 'files';
    U.fileTypeFilter = '';
    renderTabs(); renderBreadcrumb();
    if (U.view === 'category') await loadCategory(U.tab); else await loadDir(U.dir || U.home, true);
  }
  async function goBack() {
    const prev = U.stack.pop();
    if (!prev) return;
    U.forwardStack.push(currentHistoryEntry());
    if (U.forwardStack.length > 60) U.forwardStack.shift();
    await restoreHistoryEntry(prev);
  }
  async function goForward() {
    const next = U.forwardStack.pop();
    if (!next) return;
    U.stack.push(currentHistoryEntry());
    if (U.stack.length > 60) U.stack.shift();
    await restoreHistoryEntry(next);
  }
  // Alt+↑ / seta para cima: sobe para a pasta pai (avança até a raiz).
  async function goUp() {
    if (U.view === 'files') {
      const parent = U.listing.parent;
      if (parent && parent !== U.dir) await navigateTo(parent);
    } else if (U.view === 'category' || U.view === 'search' || U.view === 'apps' || U.view === 'trash') {
      await openFilesView();
    } else if (U.dir) {
      await navigateTo(U.dir);
    }
  }
  // Alt+↓ / seta para baixo: retorna à última pasta visualizada antes da atual.
  async function goDown() {
    let target = '';
    while (U.viewedDirs.length) {
      const d = U.viewedDirs.pop();
      if (d && d !== U.dir) { target = d; break; }
    }
    if (!target) { toast('Nenhuma pasta anterior para retornar', 'info'); renderBreadcrumb(); return; }
    if (U.dir && U.dir !== target) {
      U.stack.push(currentHistoryEntry());
      if (U.stack.length > 60) U.stack.shift();
    }
    U.forwardStack = [];
    U.view = 'files'; U.search.active = false; U.selection.clear(); U.fileTypeFilter = '';
    U.dir = target;
    renderTabs(); renderBreadcrumb();
    await loadDir(target);
  }
  async function openFilesView() {
    if (U.view !== 'files' && U.dir) {
      U.stack.push(currentHistoryEntry());
      if (U.stack.length > 60) U.stack.shift();
      U.forwardStack = [];
    }
    U.view = 'files'; U.search.active = false; U.selection.clear(); U.fileTypeFilter = '';
    renderTabs(); renderBreadcrumb();
    await loadDir(U.dir || U.home);
  }
  async function openCategory(tabId) {
    const c = CATS.find((x) => x.id === tabId);
    if (!c) return;
    if (U.dir) { U.stack.push(currentHistoryEntry()); if (U.stack.length > 60) U.stack.shift(); }
    U.forwardStack = [];
    U.view = 'category'; U.tab = tabId; U.search.active = false; U.selection.clear(); U.fileTypeFilter = '';
    renderTabs(); renderBreadcrumb();
    await loadCategory(tabId);
    await patchSettings({ category: tabId }, { silent: true }).catch(() => {});
  }

  async function loadDir(path, keepView) {
    const seq = ++U.loadSeq;
    setLoading(true);
    try {
      const data = await rpc('dir.list', { path: path || U.home, showHidden: U.showHidden });
      if (seq !== U.loadSeq) return;
      U.listing = data;
      U.dir = data.path;
      U.counts = {};
      renderBreadcrumb();
      renderContent();
      renderLeft();
      renderStatus();
      renderRight();
      // contagem das abas em segundo plano (soma das pastas adicionadas)
      refreshCategoryCounts();
    } catch (e) {
      if (seq !== U.loadSeq) return;
      toast(e.message || String(e), 'error');
      if (U.dir !== U.home && path !== U.home) { U.dir = U.home; setTimeout(() => loadDir(U.home), 10); }
    } finally {
      if (seq === U.loadSeq) setLoading(false);
    }
  }

  async function loadCategory(tabId) {
    const c = CATS.find((x) => x.id === tabId) || CATS[0];
    const seq = ++U.loadSeq;
    const roots = categoryRoots();
    setLoading(true);
    U.catEntries = [];
    renderContent();
    try {
      // Agrega automaticamente os arquivos de todas as pastas adicionadas.
      const results = await Promise.all(roots.map(async (root) => {
        try {
          const data = await rpc('dir.category', { path: root, category: c.cat, limit: 4000 });
          return (data.entries || []).map((e) => Object.assign({}, e, { _root: root }));
        } catch (_) { return []; }
      }));
      if (seq !== U.loadSeq) return;
      const seen = new Set();
      const merged = [];
      for (const arr of results) {
        for (const e of arr) {
          if (!e || !e.path || seen.has(e.path)) continue;
          seen.add(e.path);
          merged.push(e);
        }
      }
      U.catEntries = merged;
      U.counts[c.cat] = merged.length;
      renderTabs();
      renderContent();
      renderStatus();
    } catch (e) {
      if (seq !== U.loadSeq) return;
      toast(e.message || String(e), 'error');
    } finally { if (seq === U.loadSeq) setLoading(false); }
  }

  async function reloadCurrent(keepPosition) {
    if (U.view === 'files') return loadDir(U.dir || U.home, true);
    if (U.view === 'category') return loadCategory(U.tab);
    if (U.view === 'apps') return loadApps();
    if (U.view === 'trash') return loadTrash();
    if (U.view === 'network') return loadNetwork();
    if (U.view === 'search') return runSearch(true);
    if (U.view === 'jobs') return loadJobs();
    return loadDir(U.dir || U.home, true);
  }

  // ------------------------------------------------------------------ ORDENAÇÃO / FILTROS
  function localeCmp(a, b) { return String(a).localeCompare(String(b), 'pt-BR', { numeric: true, sensitivity: 'base' }); }
  function probeOf(path) { return U.probeCache.get(path) || null; }
  function resolutionScore(path) { const p = probeOf(path); return p && p.width ? p.width * p.height : 0; }
  function sortedEntries(entries) {
    const st = U.settings || {};
    const by = st.sortBy || 'name';
    const dir = st.sortDir === 'desc' ? -1 : 1;
    const arr = entries.slice();
    arr.sort((a, b) => {
      if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
      let cmp = 0;
      switch (by) {
        case 'type': cmp = localeCmp((a.isDir ? '0' : (a.category || 'z')) + (a.ext || ''), (b.isDir ? '0' : (b.category || 'z')) + (b.ext || '')); if (!cmp) cmp = localeCmp(a.name, b.name); break;
        case 'date': cmp = (a.modified || 0) - (b.modified || 0); if (!cmp) cmp = localeCmp(a.name, b.name); break;
        case 'size': cmp = (a.size || 0) - (b.size || 0); if (!cmp) cmp = localeCmp(a.name, b.name); break;
        case 'resolution': cmp = resolutionScore(a.path) - resolutionScore(b.path); if (!cmp) cmp = localeCmp(a.name, b.name); break;
        default: cmp = localeCmp(a.name, b.name);
      }
      return cmp * dir;
    });
    return arr;
  }
  function maybeProbeForResolution() {
    const st = U.settings || {};
    if ((st.sortBy || 'name') !== 'resolution' || U.resolutionSortBusy) return;
    const list = (U.view === 'category' ? U.catEntries : (U.listing.entries || [])).filter((e) => !e.isDir && ['image', 'video'].includes(e.category) && !U.probeCache.has(e.path));
    if (!list.length) return;
    U.resolutionSortBusy = true;
    const queue = list.slice(0, 240);
    let active = 0, done = 0;
    const pump = () => {
      if (done >= queue.length) { U.resolutionSortBusy = false; renderContent(); return; }
      while (active < 4 && done + active < queue.length) {
        const entry = queue[done + active]; active++;
        rpc('preview.probe', { path: entry.path }).then((info) => { U.probeCache.set(entry.path, info); }).catch(() => { U.probeCache.set(entry.path, {}); }).finally(() => { active--; done++; pump(); });
      }
    };
    pump();
  }

  // ------------------------------------------------------------------ CONTEÚDO
  function renderContent() {
    const grid = $('#grid'), rows = $('#rows'), empty = $('#empty'), content = $('#content');
    if (!grid) return;
    grid.hidden = false; rows.hidden = true; empty.hidden = true;
    grid.className = 'grid';
    const st = U.settings || {};
    if (st.viewMode === 'list') grid.classList.add('list-view');
    if (!st.showThumbnails) grid.classList.add('no-thumbs');
    if (!st.showNames) grid.classList.add('no-names');
    if (!st.showExtensions) grid.classList.add('no-ext');
    if (st.showDetails) grid.classList.add('show-details');
    if (st.showDirectory) grid.classList.add('show-dir');
    grid.style.setProperty('--card-size', ((Math.max(60, Math.min(200, Number(st.gridSize) || 100)) / 100) * 9.6).toFixed(2) + 'rem');

    if (U.view === 'files' || U.view === 'category' || U.view === 'search') {
      let entries;
      if (U.view === 'files') {
        entries = (U.listing.entries || []).filter((e) => {
          if (isHiddenExtension(e)) return false;
          if (U.fileTypeFilter) {
            if (e.isDir) return false;
            const ex = (e.ext || extOf(e.name) || '').toLowerCase();
            if (ex !== U.fileTypeFilter.toLowerCase()) return false;
          }
          if (isArchive(e) && st.showArchive === false) return false;
          return true;
        });
      } else if (U.view === 'category') entries = U.catEntries.filter((e) => !isHiddenExtension(e));
      else entries = U.search.results.filter((e) => !isHiddenExtension(e));
      const sorted = sortedEntries(entries);
      U.visible = sorted;
      if (!sorted.length) {
        grid.innerHTML = '';
        let title = 'Nenhum arquivo encontrado', text = '', iconName = 'folder-open';
        let actions = U.view === 'files' ? [{ label: 'Nova pasta', icon: 'plus', action: newFolderDialog }] : [];
        if (U.view === 'category') {
          const c = CATS.find((x) => x.id === U.tab);
          const roots = categoryRoots();
          const names = roots.map((f) => ovLabel('folder.' + f, baseName(f) || f)).join(', ');
          title = 'Nada em ' + (c ? c.label : '') + ' por aqui';
          text = 'Não há ' + (c ? c.label.toLowerCase() : 'itens') + ' nas pastas adicionadas' + (names ? ' (' + names + ')' : '') + '. Use "Adicionar pasta" no painel esquerdo para incluir mais pastas.';
          iconName = c ? c.icon : 'filter';
          actions = [{ label: 'Adicionar pasta…', icon: 'plus', action: addFolderDialog }];
        }
        else if (U.view === 'search') { title = 'Nada encontrado'; text = 'Nenhum resultado para "' + U.search.query + '".'; iconName = 'search'; }
        else if (U.fileTypeFilter) { title = 'Nenhum arquivo .' + U.fileTypeFilter; text = 'Nenhum arquivo com a extensão .' + U.fileTypeFilter + ' em ' + U.dir + '.'; iconName = 'filter'; actions = [{ label: 'Limpar filtro', icon: 'close', action: clearFileTypeFilter }, ...actions]; }
        else { title = 'Pasta vazia'; text = 'Solte arquivos aqui ou use o menu de contexto para criar uma pasta.'; iconName = 'folder'; }
        showEmpty(iconName, title, text, actions);
        renderSelectionDependent();
        return;
      }
      // filtro local pela busca digitada (não enviada)
      const q = ($('#searchInput').value || '').trim().toLowerCase();
      let shown = sorted;
      if (q && U.view !== 'search') {
        shown = sorted.filter((e) => e.name.toLowerCase().includes(q) || (e.path || '').toLowerCase().includes(q));
        if (!shown.length) { U.visible = sorted; grid.innerHTML = ''; showEmpty('search', 'Nada corresponde a "' + q + '"', 'Pressione Enter na busca para procurar recursivamente em ' + U.dir + '.', [{ label: 'Buscar em subpastas', icon: 'search', action: runSearch }]); renderSelectionDependent(); return; }
      }
      U.visible = shown;
      if (U.view === 'category' && categoryGrouped()) {
        const roots = categoryRoots();
        const buckets = new Map(roots.map((r) => [r, []]));
        for (const e of shown) {
          const r = rootForEntry(e, roots);
          if (!buckets.has(r)) buckets.set(r, []);
          buckets.get(r).push(e);
        }
        const orderedRoots = [...roots, ...Array.from(buckets.keys()).filter((r) => !roots.includes(r))];
        const flat = [];
        const parts = [];
        for (const r of orderedRoots) {
          const list = sortedEntries(buckets.get(r) || []);
          if (!list.length) continue;
          parts.push(groupHeaderHtml(r, list.length));
          for (const e of list) {
            const idx = flat.length;
            flat.push(e);
            parts.push(cardHtml(e, idx, true));
          }
        }
        U.visible = flat;
        grid.innerHTML = parts.join('');
      } else {
        grid.innerHTML = shown.map((entry, idx) => cardHtml(entry, idx, U.view !== 'files')).join('');
      }
      grid.dataset.mode = 'entries';
      renderSelectionDependent();
      maybeProbeForResolution();
      return;
    }
    if (U.view === 'trash') return renderTrash();
    if (U.view === 'apps') return renderApps();
    if (U.view === 'duplicates') return renderDuplicates();
    if (U.view === 'network') return renderNetwork();
    if (U.view === 'jobs') return renderJobsInContent();
  }

  function showEmpty(iconName, title, text, actions) {
    const empty = $('#empty');
    empty.hidden = false;
    empty.innerHTML = '<div class="empty-icon">' + ic(iconName) + '</div><h2>' + esc(title) + '</h2><p>' + esc(text) + '</p>' +
      (actions && actions.length ? '<div style="display:flex;gap:.4rem;flex-wrap:wrap;justify-content:center">' + actions.map((a, i) => '<button type="button" class="btn accent-btn" data-empty-action="' + i + '">' + (a.icon ? ic(a.icon) : '') + '<span>' + esc(a.label) + '</span></button>').join('') + '</div>' : '');
    $$('[data-empty-action]', empty).forEach((b) => { b.onclick = () => { const a = actions[Number(b.dataset.emptyAction)]; if (a) Promise.resolve(a.action()).catch((e) => toast(e.message, 'error')); }; });
  }

  function categoryIcon(entry) {
    if (entry.isDir) return 'folder';
    if (entry.category === 'app') return 'package';
    const byExt = fileIconFor(entry);
    if (byExt) return byExt;
    switch (entry.category) {
      case 'image': return 'image'; case 'video': return 'video'; case 'audio': return 'audio';
      case 'document': return 'document'; default: return isArchive(entry) ? 'archive' : 'file';
    }
  }
  function nameParts(entry) {
    const name = entry.name || '';
    if (entry.isDir) return { stem: name, ext: '' };
    if (/\.tar\.(gz|xz|bz2)$/i.test(name)) { const stem = name.replace(/\.tar\.(gz|xz|bz2)$/i, ''); return { stem, ext: name.slice(stem.length + 1) }; }
    const i = name.lastIndexOf('.');
    if (i <= 0) return { stem: name, ext: '' };
    return { stem: name.slice(0, i), ext: name.slice(i + 1) };
  }
  function cardHtml(entry, idx, showDir) {
    const st = U.settings || {};
    const sel = U.selection.has(entry.path) ? ' selected' : '';
    const cutCls = U.clipboard && U.clipboard.mode === 'cut' && U.clipboard.paths.includes(entry.path) ? ' cut' : '';
    const ovKey = (entry.isDir ? 'folder.' : 'file.') + entry.path;
    const baseIcon = categoryIcon(entry);
    const iconName = ovIcon(ovKey, baseIcon);
    const customLabel = (U.settings && U.settings.labelOverrides && U.settings.labelOverrides[ovKey]) || '';
    const parts = nameParts(entry);
    let thumbInner = '';
    const thumbEligible = canHaveThumb(entry);
    if (thumbEligible) {
      // Miniaturas fornecidas pelo GNOME (cache/thumbnailers do sistema), com fallback para o ícone.
      thumbInner = '<span class="cat-icon thumb-fallback">' + renderIcon(iconName) + '</span>' +
        '<img loading="lazy" decoding="async" src="' + esc(thumbUrl(entry.path, 360)) + '" alt="" draggable="false" onerror="this.parentElement.classList.add(\'no-img\');this.remove()">';
    } else if (entry.isDir) {
      if (String(iconName).startsWith(IMG_OV_PREFIX)) thumbInner = '<span class="dir-thumb">' + renderIcon(iconName) + '</span>';
      else thumbInner = '<span class="dir-thumb">' + renderIcon(iconName) + '</span>';
    } else {
      thumbInner = '<span class="cat-icon">' + renderIcon(iconName) + '</span>';
    }
    const live = (U.slideshow.on && U.slideshow.current === entry.path) ? '<span class="card-live-badge">no papel de parede</span>' : '';
    const media = probeOf(entry.path);
    const details = [];
    if (!entry.isDir) details.push('<div class="row"><span>Tamanho</span><span>' + humanSize(entry.size) + '</span></div>');
    details.push('<div class="row"><span>Modificado</span><span>' + fmtDate(entry.modified) + '</span></div>');
    if (media && media.width) details.push('<div class="row"><span>Resolução</span><span>' + media.width + '×' + media.height + '</span></div>');
    if (entry.isDir && entry.children) details.push('<div class="row"><span>Itens</span><span>' + entry.children + '</span></div>');
    const dirLine = showDir ? '<span class="card-dir" title="' + esc(entry.path) + '">' + esc(parentOf(entry.path)) + '</span>' : '';
    const shownStem = customLabel || parts.stem;
    const shownExt = customLabel ? '' : parts.ext;
    const hoverHint = !entry.isDir && (entry.category === 'image' || entry.category === 'video') ? '\n\nPressione enter para aplicar como plano de fundo' : '';
    return '<div class="card' + (entry.isDir ? ' is-dir' : '') + sel + cutCls + '" data-path="' + esc(entry.path) + '" data-idx="' + idx + '" draggable="true" title="' + esc(entry.name + '\n' + entry.path + hoverHint) + '">' +
      '<div class="card-thumb"><span class="card-badge">' + renderIcon(iconName) + '</span>' + live + thumbInner + '</div>' +
      '<div class="card-info"><span class="card-name"><span class="name-stem">' + esc(shownStem) + '</span>' + (shownExt ? '<span class="card-ext">' + esc(shownExt) + '</span>' : '') + '</span>' +
      '<span class="card-details">' + details.join('') + '</span>' + dirLine + '</div></div>';
  }
  function renderSelectionDependent() {
    // atualiza apenas classes de seleção
    $$('#grid .card').forEach((c) => c.classList.toggle('selected', U.selection.has(c.dataset.path)));
    renderStatus();
    updateTabsActions();
    renderRight();
    if (U.view === 'files' || U.view === 'category' || U.view === 'search') updateBreadcrumbSelection?.();
  }
  let updateBreadcrumbSelection = null;

  function entryByPath(path) {
    if (U.view === 'category') return U.catEntries.find((e) => e.path === path);
    if (U.view === 'search') return U.search.results.find((e) => e.path === path);
    if (U.view === 'trash') return null;
    return (U.listing.entries || []).find((e) => e.path === path);
  }
  function selectedEntries() {
    const out = [];
    for (const p of U.selection) {
      const e = entryByPath(p);
      if (e) out.push(e);
      else if (U.view !== 'files' && U.view !== 'category' && U.view !== 'search' && U.extraEntries && U.extraEntries[p]) out.push(U.extraEntries[p]);
      else out.push({ name: baseName(p), path: p, isDir: false, ext: extOf(p), category: 'other', size: 0, modified: 0 });
    }
    return out;
  }

  // ------------------------------------------------------------------ SELEÇÃO / CLIQUES NO GRID
  function selectSingle(entry) { U.selection.clear(); U.selection.add(entry.path); U.anchor = entry.path; }
  function bindContentEvents() {
    const content = $('#content');
    content.addEventListener('click', (e) => {
      const groupHead = e.target.closest('.cat-group-head');
      if (groupHead && groupHead.dataset.groupPath) {
        e.preventDefault();
        if (!(U.view === 'files' && U.dir === groupHead.dataset.groupPath)) navigateTo(groupHead.dataset.groupPath).catch((err) => toast(err.message || String(err), 'error'));
        return;
      }
      const card = e.target.closest('#grid .card');
      if (!card) return;
      const entry = entryByPath(card.dataset.path);
      if (!entry) return;
      const idx = Number(card.dataset.idx);
      if (e.ctrlKey || e.metaKey || e.altKey) {
        if (U.selection.has(entry.path)) U.selection.delete(entry.path); else U.selection.add(entry.path);
        U.anchor = entry.path;
      } else if (e.shiftKey && U.anchor) {
        const a = U.visible.findIndex((x) => x.path === U.anchor);
        if (a >= 0) { const [lo, hi] = a < idx ? [a, idx] : [idx, a]; for (let i = lo; i <= hi; i++) U.selection.add(U.visible[i].path); }
      } else {
        selectSingle(entry);
      }
      renderSelectionDependent();
      setPreview(entry);
    });
    content.addEventListener('dblclick', (e) => {
      const card = e.target.closest('#grid .card');
      if (card) {
        const entry = entryByPath(card.dataset.path);
        if (entry) { e.preventDefault(); primaryAction(entry).catch((err) => toast(err.message, 'error')); return; }
      }
      const row = e.target.closest('[data-row-dbl]');
      if (row) { e.preventDefault(); const fn = rowHandlers[row.dataset.rowDbl + ':' + row.dataset.rowId]; if (fn) fn(); }
    });
    content.addEventListener('contextmenu', (e) => {
      const groupHead = e.target.closest('.cat-group-head');
      if (groupHead && groupHead.dataset.groupPath) {
        e.preventDefault();
        const gp = groupHead.dataset.groupPath;
        showContext(e.clientX, e.clientY, [
          { header: ovLabel('folder.' + gp, baseName(gp) || gp) },
          { label: 'Abrir pasta', icon: 'folder-open', action: () => navigateTo(gp) },
          { label: 'Mostrar por pastas', icon: 'folder', checked: !!categoryGrouped(), action: toggleCategoryGrouped },
          { separator: true },
          { label: 'Remover dos acessos', icon: 'trash', danger: true, action: async () => {
              const folders = (U.settings.folders || []).filter((x) => normalizeFolderPath(x) !== normalizeFolderPath(gp));
              try {
                await patchSettings({ folders });
                await loadLeftData(); await reloadCurrent(true);
                toast('Pasta removida dos acessos', 'ok');
              } catch (err) { toast(err.message || String(err), 'error'); }
            } },
        ]);
        return;
      }
      const card = e.target.closest('#grid .card');
      if (card) {
        e.preventDefault();
        const entry = entryByPath(card.dataset.path);
        if (!entry) return;
        if (!U.selection.has(entry.path)) { selectSingle(entry); renderSelectionDependent(); setPreview(entry); }
        showContext(e.clientX, e.clientY, fileContextItems(entry));
        return;
      }
      const row = e.target.closest('[data-row-ctx]');
      if (row) {
        e.preventDefault();
        const key = row.dataset.rowCtx + ':' + row.dataset.rowId;
        const fn = rowCtxHandlers[key] || rowCtxHandlers[row.dataset.rowCtx];
        if (fn) { const items = fn(e); if (items) showContext(e.clientX, e.clientY, items); }
        return;
      }
      // área viva (fundo)
      e.preventDefault();
      showContext(e.clientX, e.clientY, backgroundContextItems(e));
    });
    // drag & drop interno (mover para uma pasta)
    content.addEventListener('dragstart', (e) => {
      const card = e.target.closest('#grid .card');
      if (!card) return;
      const path = card.dataset.path;
      const paths = U.selection.has(path) ? Array.from(U.selection) : [path];
      U.dragPaths = paths;
      try { e.dataTransfer.setData('application/x-wpcore-paths', JSON.stringify(paths)); e.dataTransfer.setData('text/plain', paths.join('\n')); e.dataTransfer.effectAllowed = 'copyMove'; } catch (_) {}
    });
    content.addEventListener('dragover', (e) => {
      const card = e.target.closest('#grid .card');
      if (card) {
        const entry = entryByPath(card.dataset.path);
        if (entry && entry.isDir) { e.preventDefault(); card.classList.add('drag-over'); e.dataTransfer.dropEffect = e.ctrlKey ? 'copy' : 'move'; }
      } else if (U.view === 'files' && U.dragPaths && U.dragPaths.length) { e.preventDefault(); }
    });
    content.addEventListener('dragleave', (e) => { const card = e.target.closest('#grid .card'); if (card) card.classList.remove('drag-over'); });
    content.addEventListener('drop', async (e) => {
      const card = e.target.closest('#grid .card');
      let raw = '';
      try { raw = e.dataTransfer.getData('application/x-wpcore-paths') || ''; } catch (_) {}
      if (raw && card) {
        e.preventDefault(); card.classList.remove('drag-over');
        let paths = []; try { paths = JSON.parse(raw); } catch (_) {}
        const target = entryByPath(card.dataset.path);
        if (target && target.isDir && paths.length) {
          const cut = !e.ctrlKey;
          try {
            const { job } = await startTransfer(paths, target.path, cut);
            if (job && job.status === 'error') toast(job.message || 'Falha ao mover/copiar', 'error');
            else toast((cut ? 'Movido(s) para ' : 'Copiado(s) para ') + target.name, 'ok');
            U.dragPaths = null; await reloadCurrent(true);
          } catch (err) { toast(err.message, 'error'); }
        }
        return;
      }
      if (U.view === 'files') e.preventDefault();
    });
    content.addEventListener('scroll', () => closeContext(), { passive: true });
    content.addEventListener('keydown', (e) => {
      const card = e.target && e.target.closest ? e.target.closest('#grid .card') : null;
      if (!card) return;
      const entry = entryByPath(card.dataset.path);
      if (!entry) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        primaryAction(entry).catch((err) => toast(err.message || String(err), 'error'));
      } else if (e.key === ' ') {
        e.preventDefault();
        selectSingle(entry);
        renderSelectionDependent();
        setPreview(entry);
      }
    });
  }
  const rowHandlers = {};
  const rowCtxHandlers = {};

  async function primaryAction(entry) {
    if (entry.isDir) { await navigateTo(entry.path); return; }
    if (entry.category === 'audio') { setPreview(entry); openWithDialog([entry.path], { media: true }); return; }
    if (entry.category === 'app') { installApp(entry); return; }
    if (isArchive(entry)) { openExtractDialog(entry); return; }
    try { await rpc('file.open', { path: entry.path }); } catch (e) { toast(e.message, 'error'); }
  }

  // ------------------------------------------------------------------ LIXEIRA (view)
  async function loadTrash() {
    try {
      const data = await rpc('trash.list');
      U.trash = data.items || [];
      renderLeft(); renderContent(); renderBreadcrumb(); renderStatus();
    } catch (e) { toast(e.message, 'error'); }
  }
  async function openTrashView() {
    if (U.dir && U.view !== 'trash') U.stack.push({ view: 'files', dir: U.dir, tab: U.tab });
    U.view = 'trash'; U.selection.clear();
    renderTabs(); renderBreadcrumb(); renderLeft();
    await loadTrash();
  }
  function renderTrash() {
    $('#grid').innerHTML = '';
    const rows = $('#rows'); rows.hidden = false;
    if (!U.trash.length) { showEmpty('trash', 'Lixeira vazia', 'Os arquivos enviados para a lixeira aparecem aqui e podem ser restaurados para o local original.', []); return; }
    rows.innerHTML = '<div class="row-card" style="background:transparent;border-style:dashed"><div class="row-icon">' + ic('trash') + '</div><div class="row-main"><div class="row-title">' + U.trash.length + ' item(ns) na lixeira</div><div class="row-sub">Restaurar devolve cada item à pasta de origem. Esvaziar remove tudo permanentemente.</div></div><div class="row-actions"><button type="button" class="btn small" data-empty-trash>' + ic('delete') + '<span>Esvaziar lixeira</span></button></div></div>' +
      U.trash.map((t) => '<div class="row-card" data-trash="' + esc(t.name) + '" data-row-ctx="trash" data-row-id="' + esc(t.name) + '">' +
        '<div class="row-icon">' + ic(t.isDir ? 'folder' : (t.ext === 'png' || t.ext === 'jpg' || t.ext === 'jpeg' ? 'image' : t.ext === 'mp4' || t.ext === 'mkv' ? 'video' : 'file')) + '</div>' +
        '<div class="row-main"><div class="row-title">' + esc(t.name) + '</div><div class="row-sub">Original: ' + esc(t.original || '—') + ' · ' + humanSize(t.size) + ' · excluído em ' + esc((t.deletedAt || '').replace('T', ' ')) + '</div></div>' +
        '<div class="row-actions"><button type="button" class="btn small" data-trash-restore="' + esc(t.name) + '" title="Restaurar para o local original">' + ic('refresh') + '<span class="ui-text">Restaurar</span></button>' +
        '<button type="button" class="btn small danger-btn" data-trash-delete="' + esc(t.name) + '" title="Excluir permanentemente">' + ic('delete') + '<span class="ui-text">Excluir</span></button></div></div>').join('');
    $$('[data-trash-restore]', rows).forEach((b) => b.onclick = async () => { try { const r = await rpc('trash.restore', { name: b.dataset.trashRestore }); toast(r.message || 'Restaurado', 'ok'); await loadTrash(); } catch (e) { toast(e.message, 'error'); } });
    $$('[data-trash-delete]', rows).forEach((b) => b.onclick = () => deleteTrashItemPermanent(b.dataset.trashDelete));
    const emptyBtn = $('[data-empty-trash]', rows); if (emptyBtn) emptyBtn.onclick = emptyTrashDialog;
    rowCtxHandlers['trash'] = (e) => {
      const row = e.target.closest('[data-trash]'); if (!row) return null;
      const name = row.dataset.trash;
      return [
        { label: 'Restaurar', icon: 'refresh', action: () => rpc('trash.restore', { name }).then((r) => { toast(r.message || 'Restaurado', 'ok'); return loadTrash(); }) },
        { label: 'Excluir permanentemente', icon: 'delete', danger: true, action: () => deleteTrashItemPermanent(name) },
        { label: 'Propriedades', icon: 'info', action: () => showTrashProperties(name) },
        { separator: true },
        { label: 'Abrir local original', icon: 'folder-open', action: () => { const t = U.trash.find((x) => x.name === name); if (t) rpc('file.open', { path: parentOf(t.original) }).catch(() => {}); } },
      ];
    };
  }
  function deleteTrashItemPermanent(name) {
    confirmDialog('Excluir permanentemente', 'O item <strong>' + esc(name) + '</strong> será removido da lixeira e não poderá ser recuperado. Continuar?', 'Excluir', async () => {
      await rpc('trash.deletePermanent', { name }); toast('Item excluído permanentemente', 'ok'); await loadTrash();
    }, true);
  }
  function emptyTrashDialog() {
    if (!U.trash.length) { toast('A lixeira já está vazia', 'info'); return; }
    confirmDialog('Esvaziar lixeira', 'Todos os <strong>' + U.trash.length + ' item(ns)</strong> da lixeira serão excluídos permanentemente. Esta ação não pode ser desfeita.', 'Esvaziar', async () => {
      const r = await rpc('trash.empty'); toast(r.message || 'Lixeira esvaziada', 'ok'); await loadTrash();
    }, true);
  }
  async function restoreAllTrash() {
    if (!U.trash.length) return;
    let ok = 0, fail = 0;
    for (const t of U.trash.slice()) { try { await rpc('trash.restore', { name: t.name }); ok++; } catch (_) { fail++; } }
    toast(ok + ' item(ns) restaurado(s)' + (fail ? ', ' + fail + ' falha(s)' : ''), fail ? 'info' : 'ok');
    await loadTrash();
  }
  function showTrashProperties(name) {
    const t = U.trash.find((x) => x.name === name); if (!t) return;
    openModal({
      title: 'Propriedades do item na lixeira', icon: 'info', size: 'narrow',
      bodyHtml: '<div class="kv"><span class="k">Nome</span><span class="v">' + esc(t.name) + '</span><span class="k">Original</span><span class="v">' + esc(t.original) + '</span><span class="k">Excluído em</span><span class="v">' + esc(t.deletedAt) + '</span><span class="k">Tamanho</span><span class="v">' + humanSize(t.size) + '</span><span class="k">Tipo</span><span class="v">' + (t.isDir ? 'Pasta' : 'Arquivo ' + t.ext) + '</span></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
    });
  }

  // ------------------------------------------------------------------ APPS (view)
  async function loadApps() {
    const roots = categoryRoots();
    U.appScanRoot = roots.join(' · ');
    U.appsLoading = true; renderContent();
    const [scans, instRes] = await Promise.all([
      Promise.allSettled(roots.map((root) => rpc('apps.scan', { root }))),
      rpc('apps.installed').catch(() => null),
    ]);
    const seen = new Set();
    const merged = [];
    let firstErr = null;
    scans.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        for (const a of ((r.value && r.value.apps) || [])) {
          if (!a || !a.path || seen.has(a.path)) continue;
          seen.add(a.path);
          merged.push(Object.assign({}, a, { _root: roots[i] }));
        }
      } else if (!firstErr) firstErr = r.reason;
    });
    U.apps = merged;
    if (firstErr && !merged.length) toast(firstErr.message || String(firstErr), 'error');
    U.installedApps = (instRes && instRes.apps) || [];
    U.appsLoading = false; renderBreadcrumb(); renderContent(); renderStatus();
  }
  function openAppsView() {
    if (U.view !== 'apps') {
      U.stack.push(currentHistoryEntry());
      if (U.stack.length > 60) U.stack.shift();
      U.forwardStack = [];
    }
    U.view = 'apps'; U.tab = 'apps'; U.selection.clear(); U.search.active = false; U.fileTypeFilter = '';
    renderTabs(); renderBreadcrumb(); renderLeft(); loadApps();
  }
  function renderApps() {
    $('#grid').innerHTML = '';
    const rows = $('#rows'); rows.hidden = false;
    const roots = categoryRoots();
    const rootLabel = roots.map((r) => ovLabel('folder.' + r, baseName(r) || r)).join(', ');
    const head = '<div class="row-card" style="background:transparent;border-style:dashed"><div class="row-icon">' + ic('app') + '</div><div class="row-main"><div class="row-title">Apps — instalar e desinstalar</div><div class="row-sub">Instaláveis (.deb e .sh) nas pastas adicionadas: ' + esc(rootLabel) + ' · ' + U.apps.length + ' para instalar · ' + U.installedApps.length + ' instalado(s) pelo usuário</div></div><div class="row-actions"><button type="button" class="btn small" data-app-rescan>' + ic('refresh') + '<span>Atualizar</span></button></div></div>';
    if (U.appsLoading) { rows.innerHTML = head + '<div class="side-empty">Analisando pacotes e aplicativos instalados…</div>'; bindAppRows(); return; }
    const installedHtml = U.installedApps.length
      ? '<div class="row-card" style="background:transparent;border-style:dashed"><div class="row-icon">' + ic('check') + '</div><div class="row-main"><div class="row-title">Aplicativos instalados pelo usuário</div><div class="row-sub">Somente aplicativos instalados pelo usuário podem ser desinstalados aqui (pacotes do sistema e bibliotecas são protegidos).</div></div></div>' +
        U.installedApps.map((a, idx) => {
          const srcLabel = a.source === 'flatpak-user' ? 'Flatpak (usuário)' : a.source === 'appimage-user' ? 'AppImage (usuário)' : 'Wallpcore';
          return '<div class="row-card" data-installed-app="' + idx + '" data-row-ctx="installed" data-row-id="' + idx + '">' +
            '<div class="row-icon">' + ic(a.kind === 'appimage' ? 'app' : a.kind === 'flatpak' ? 'package' : a.kind === 'deb' ? 'package' : 'terminal') + '</div>' +
            '<div class="row-main"><div class="row-title">' + esc(a.name || a.package || baseName(a.path)) + ' <span class="tag ok">' + esc(a.kind) + '</span>' + (a.version ? ' <span class="tag">v' + esc(a.version) + '</span>' : '') + ' <span class="tag">' + esc(srcLabel) + '</span></div>' +
            '<div class="row-sub">' + (a.package ? 'pacote ' + esc(a.package) + ' · ' : '') + esc(a.path || '') + (a.size ? ' · ' + humanSize(a.size) : '') + '</div></div>' +
            '<div class="row-actions"><button type="button" class="btn small danger-btn" data-app-uninstall="' + idx + '">' + ic('trash') + '<span>Desinstalar</span></button></div></div>';
        }).join('')
      : '';
    const appRowHtml = (a) =>
      '<div class="row-card" data-app="' + esc(a.path) + '" data-row-ctx="app" data-row-id="' + esc(a.path) + '">' +
      '<div class="row-icon">' + ic(a.kind === 'deb' ? 'package' : 'file-shell') + '</div>' +
      '<div class="row-main"><div class="row-title">' + esc(a.name) + ' <span class="tag accent">' + esc(a.kind) + '</span>' + (a.version ? ' <span class="tag">v' + esc(a.version) + '</span>' : '') + '</div>' +
      '<div class="row-sub">' + esc(a.description || '') + (a.package ? ' · pacote ' + esc(a.package) : '') + ' · ' + humanSize(a.size) + '</div></div>' +
      '<div class="row-actions"><button type="button" class="btn small accent-btn" data-app-install="' + esc(a.path) + '">' + ic('download') + '<span>Instalar</span></button></div></div>';
    let installableHtml = '';
    if (U.apps.length) {
      const intro = '<div class="row-card" style="background:transparent;border-style:dashed"><div class="row-icon">' + ic('download') + '</div><div class="row-main"><div class="row-title">Disponíveis para instalar</div><div class="row-sub">Pacotes .deb e scripts .sh ainda não instalados.</div></div></div>';
      if (categoryGrouped()) {
        const buckets = new Map();
        for (const a of U.apps) {
          const r = rootForEntry(a, roots);
          if (!buckets.has(r)) buckets.set(r, []);
          buckets.get(r).push(a);
        }
        const ordered = [...roots.filter((r) => buckets.has(r)), ...Array.from(buckets.keys()).filter((r) => !roots.includes(r))];
        installableHtml = intro + ordered.map((r) => groupHeaderHtml(r, buckets.get(r).length) + buckets.get(r).map(appRowHtml).join('')).join('');
      } else {
        installableHtml = intro + U.apps.map(appRowHtml).join('');
      }
    }
    if (!U.installedApps.length && !U.apps.length) {
      rows.innerHTML = head;
      showEmpty('app', 'Nenhum app encontrado', 'Coloque arquivos .deb ou .sh nas pastas adicionadas (' + rootLabel + ') e use Atualizar. Aplicativos já instalados são ocultados dos instaláveis.', [{ label: 'Adicionar pasta…', icon: 'plus', action: addFolderDialog }, { label: 'Atualizar', icon: 'refresh', action: loadApps }]);
      bindAppRows(); return;
    }
    showEmptyHide();
    rows.innerHTML = head + installedHtml + installableHtml;
    bindAppRows();
  }
  function showEmptyHide() { $('#empty').hidden = true; }
  function bindAppRows() {
    const rows = $('#rows');
    const rescan = $('[data-app-rescan]', rows); if (rescan) rescan.onclick = loadApps;
    $$('[data-app-install]', rows).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const app = U.apps.find((a) => a.path === b.dataset.appInstall); if (app) installApp(app); }; });
    $$('[data-app-uninstall]', rows).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const app = U.installedApps[Number(b.dataset.appUninstall)]; if (app) uninstallApp(app); }; });
    rowCtxHandlers['app'] = (e) => { const row = e.target.closest('[data-app]'); if (!row) return null; const app = U.apps.find((a) => a.path === row.dataset.app); if (!app) return null; return [
      { label: 'Instalar', icon: 'download', action: () => installApp(app) },
      { label: 'Abrir no terminal', icon: 'terminal', action: () => rpc('file.openTerminal', { path: parentOf(app.path) }).catch((err) => toast(err.message, 'error')) },
      { label: 'Abrir pasta do arquivo', icon: 'folder-open', action: () => navigateTo(parentOf(app.path)) },
      { label: 'Propriedades', icon: 'info', action: () => rpc('file.properties', { path: app.path }).then(showPropertiesModal) },
    ]; };
    rowCtxHandlers['installed'] = (e) => { const row = e.target.closest('[data-installed-app]'); if (!row) return null; const app = U.installedApps[Number(row.dataset.installedApp)]; if (!app) return null; return [
      { label: 'Desinstalar', icon: 'trash', danger: true, action: () => uninstallApp(app) },
      ...(app.path ? [{ label: 'Abrir pasta do arquivo', icon: 'folder-open', action: () => navigateTo(parentOf(app.path)) }] : []),
      ...(app.path ? [{ label: 'Abrir no terminal', icon: 'terminal', action: () => rpc('file.openTerminal', { path: parentOf(app.path) }).catch((err) => toast(err.message, 'error')) }] : []),
    ]; };
  }
  function uninstallApp(app) {
    const title = app.name || app.package || baseName(app.path) || 'aplicativo';
    const detail = app.kind === 'deb'
      ? 'O sistema pedirá sua senha de administrador (PolicyKit/pkexec) para remover o pacote <strong>' + esc(app.package || title) + '</strong> via dpkg.'
      : app.kind === 'flatpak'
        ? 'O Flatpak <strong>' + esc(app.package || title) + '</strong> será desinstalado do escopo do usuário.'
        : app.kind === 'appimage'
          ? 'O arquivo AppImage <strong>' + esc(app.path) + '</strong> e seus atalhos do usuário serão removidos.'
          : 'O registro do aplicativo/script <strong>' + esc(title) + '</strong> será removido.';
    confirmDialog('Desinstalar aplicativo', 'Desinstalar <strong>' + esc(title) + '</strong>?<br><br>' + detail, 'Desinstalar', async () => {
      setStatusFlash('Desinstalando ' + title + '…');
      try {
        const r = await rpc('apps.uninstall', { kind: app.kind, package: app.package || '', path: app.path || '' });
        toast(r.message || ('Desinstalado: ' + title), 'ok');
        await loadApps();
      } finally { setStatusFlash(''); }
    }, true);
  }
  async function installApp(entryOrApp) {
    const path = entryOrApp.path; const name = entryOrApp.name;
    confirmDialog('Instalar aplicativo', 'Instalar <strong>' + esc(name) + '</strong>?<br><br>O sistema pedirá sua senha de administrador (PolicyKit/pkexec) para ' + (path.toLowerCase().endsWith('.deb') ? 'instalar o pacote .deb via dpkg' : 'executar o script .sh') + '.', 'Instalar', async () => {
      setStatusFlash('Instalando ' + name + '…');
      try {
        const r = await rpc('apps.install', { path });
        toast('Instalação concluída: ' + name, 'ok');
        if (U.view === 'apps') await loadApps(); else if (U.view === 'files') await loadDir(U.dir, true);
        if (r.output) console.log(r.output);
      } finally { setStatusFlash(''); }
    });
  }

  // ------------------------------------------------------------------ DUPLICADOS (view)
  async function openDuplicatesView() {
    U.view = 'duplicates'; U.selection.clear();
    renderTabs(); renderBreadcrumb(); renderContent();
    if (!U.dupGroups.length) startDuplicateScan();
  }
  async function startDuplicateScan(roots) {
    U.dupLoading = true; U.dupGroups = []; U.dupScanned = false;
    U.dupRoots = roots || [U.dir || U.home];
    renderContent();
    try {
      const r = await rpc('file.duplicates', { roots: U.dupRoots, maxFiles: 20000 });
      U.dupGroups = r.groups || [];
      U.dupScanned = true;
    } catch (e) { toast(e.message, 'error'); }
    U.dupLoading = false; renderContent();
  }
  function renderDuplicates() {
    $('#grid').innerHTML = '';
    const rows = $('#rows'); rows.hidden = false;
    const totalDup = U.dupGroups.reduce((a, g) => a + Math.max(0, g.files.length - 1), 0);
    const wasted = U.dupGroups.reduce((a, g) => a + Math.max(0, g.files.length - 1) * (g.size || 0), 0);
    const head = '<div class="row-card" style="background:transparent;border-style:dashed"><div class="row-icon">' + ic('copy') + '</div><div class="row-main"><div class="row-title">Excluir duplicados</div><div class="row-sub">Analisando: ' + esc(U.dupRoots.join(', ') || U.dir) + ' · ' + (U.dupScanned ? U.dupGroups.length + ' grupo(s), ' + totalDup + ' cópia(s) extras (' + humanSize(wasted) + ')' : '') + '</div></div><div class="row-actions"><button type="button" class="btn small" data-dup-scan>' + ic('refresh') + '<span>Reanalisar pasta atual</span></button></div></div>';
    if (U.dupLoading) { rows.innerHTML = head + '<div class="side-empty">Comparando arquivos por tamanho e SHA-256…</div>'; bindDupRows(); return; }
    if (!U.dupGroups.length) {
      showEmpty('check', 'Nenhum duplicado encontrado', 'Nenhum arquivo idêntico (mesmo conteúdo) foi encontrado em ' + U.dupRoots.join(', ') + '.', [{ label: 'Reanalisar', icon: 'refresh', action: () => startDuplicateScan() }]);
      rows.innerHTML = head; bindDupRows(); return;
    }
    showEmptyHide();
    rows.innerHTML = head + U.dupGroups.map((g, gi) =>
      '<div class="row-card" style="flex-direction:column;align-items:stretch;gap:.4rem"><div style="display:flex;align-items:center;gap:.5rem"><div class="row-icon">' + ic('duplicate') + '</div><div class="row-main"><div class="row-title">Grupo ' + (gi + 1) + ' · ' + g.files.length + ' cópias · ' + humanSize(g.size) + '</div><div class="row-sub">SHA-256 ' + esc((g.hash || '').slice(0, 20)) + '…</div></div><div class="row-actions"><button type="button" class="btn small danger-btn" data-dup-keep="' + gi + '">' + ic('check') + '<span>Manter o 1º e excluir as cópias</span></button></div></div>' +
      g.files.map((f, fi) => '<div style="display:flex;align-items:center;gap:.5rem;padding:.3rem .45rem;border:1px solid var(--border-soft);border-radius:6px;background:var(--bg-panel-alt)"><span class="tag' + (fi === 0 ? ' ok' : '') + '" style="flex-shrink:0">' + (fi === 0 ? 'manter' : 'cópia') + '</span><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.84rem" title="' + esc(f) + '">' + esc(f) + '</span>' +
      '<button type="button" class="btn small ghost-btn" data-dup-open="' + esc(f) + '">' + ic('folder-open') + '</button><button type="button" class="btn small danger-btn" data-dup-del="' + gi + ':' + fi + '">' + ic('trash') + '<span class="ui-text">Lixeira</span></button></div>').join('') + '</div>').join('');
    bindDupRows();
  }
  function bindDupRows() {
    const rows = $('#rows');
    const sc = $('[data-dup-scan]', rows); if (sc) sc.onclick = () => startDuplicateScan();
    $$('[data-dup-keep]', rows).forEach((b) => b.onclick = () => {
      const g = U.dupGroups[Number(b.dataset.dupKeep)]; if (!g) return;
      const others = g.files.slice(1);
      confirmDialog('Excluir cópias duplicadas', 'Manter <strong>' + esc(baseName(g.files[0])) + '</strong> e mover as outras <strong>' + others.length + '</strong> cópia(s) para a lixeira?', 'Mover para a lixeira', async () => {
        await rpc('file.trash', { paths: others }); toast(others.length + ' cópia(s) movida(s) para a lixeira', 'ok');
        g.files = [g.files[0]]; U.dupGroups = U.dupGroups.filter((x) => x.files.length > 1); await loadLeftData(); renderContent();
      });
    });
    $$('[data-dup-del]', rows).forEach((b) => b.onclick = async () => {
      const [gi, fi] = b.dataset.dupDel.split(':').map(Number);
      const g = U.dupGroups[gi]; if (!g || g.files.length <= 1) return;
      const path = g.files[fi];
      try { await rpc('file.trash', { paths: [path] }); g.files.splice(fi, 1); toast('Cópia movida para a lixeira', 'ok'); await loadLeftData(); renderContent(); } catch (e) { toast(e.message, 'error'); }
    });
    $$('[data-dup-open]', rows).forEach((b) => b.onclick = () => navigateTo(parentOf(b.dataset.dupOpen)));
  }
  async function deleteCopiesOfSelection() {
    const entries = selectedEntries();
    if (!entries.length) { toast('Selecione os arquivos para comparar', 'info'); return; }
    const selected = entries.map((e) => e.path);
    let groups = [];
    if (U.view === 'duplicates' && U.dupGroups.length) {
      groups = U.dupGroups.map((g) => ({ files: g.files.filter((f) => selected.includes(f)) })).filter((g) => g.files.length > 1);
      if (!groups.length) groups = U.dupGroups.filter((g) => g.files.some((f) => selected.includes(f)));
    } else {
      // Procura cópias dos selecionados na pasta atual
      const root = U.dir || U.home;
      const r = await rpc('file.duplicates', { roots: [root], maxFiles: 20000 }).catch(() => null);
      if (r) groups = (r.groups || []).filter((g) => g.files.some((f) => selected.includes(f)));
    }
    if (!groups.length) { toast('Nenhuma cópia extra encontrada para os itens selecionados', 'info'); return; }
    const toTrash = [];
    for (const g of groups) {
      const selInGroup = g.files.filter((f) => selected.includes(f));
      const keep = selInGroup[0] || g.files[0];
      for (const f of g.files) if (f !== keep) toTrash.push(f);
    }
    if (!toTrash.length) { toast('Nada a excluir', 'info'); return; }
    confirmDialog('Excluir cópias', 'Manter um arquivo de cada grupo selecionado e mover <strong>' + toTrash.length + ' cópia(s)</strong> idêntica(s) para a lixeira?', 'Excluir cópias', async () => {
      await rpc('file.trash', { paths: toTrash }); toast(toTrash.length + ' cópia(s) movida(s) para a lixeira', 'ok');
      U.selection.clear(); await loadLeftData(); await reloadCurrent(true);
    }, true);
  }

  // ------------------------------------------------------------------ PAINEL DIREITO
  const RIGHT_SECTIONS = [
    ['preview', 'eye', 'Prévia', ''],
    ['file', 'file', 'Arquivo', ''],
    ['details', 'list', 'Detalhes do arquivo', ''],
    ['app', 'monitor', 'Aplicação', ''],
    ['display', 'play', 'Exibição', ''],
    ['convert', 'convert', 'Converter', ''],
    ['jobs', 'clock', 'Tarefas', ''],
  ];

  function mountRightShell() {
    const body = $('#rightBody');
    if (!body || body.dataset.built) return;
    body.dataset.built = '1';
    body.innerHTML = RIGHT_SECTIONS.map(([id, iconName, label]) => {
      const key = 'right.' + id;
      return '<div class="r-section" data-rs="' + id + '">' +
        '<button type="button" class="r-section-head" data-rstoggle="' + id + '" title="Clique para expandir/recolher · botão direito para personalizar">' +
        ic('chevron-down', 'sec-chevron') + iconSpan(key, iconName, 'sec-icon') + '<span class="ui-text">' + esc(ovLabel(key, label)) + '</span>' +
        '<span class="r-hint" id="rhint-' + id + '"></span></button>' +
        '<div class="r-section-body" id="' + id + 'Body"></div></div>';
    }).join('');
    body.addEventListener('click', (e) => {
      const head = e.target.closest('.r-section-head'); if (!head) return;
      const id = head.dataset.rstoggle;
      const sec = head.closest('.r-section');
      const collapsed = !sec.classList.contains('collapsed');
      sec.classList.toggle('collapsed', collapsed);
      U.rightSections[id] = collapsed;
    });
    body.addEventListener('contextmenu', (e) => {
      const inConvert = e.target.closest('#convertBody');
      const head = e.target.closest('.r-section-head');
      if (!head && !inConvert) return;
      e.preventDefault();
      const id = head ? head.dataset.rstoggle : 'convert';
      if (id === 'convert') {
        const sel = (typeof currentSelectedEntry === 'function' ? currentSelectedEntry() : null) || (U.preview.path ? { path: U.preview.path, category: U.preview.kind } : null) || {};
        const tab = (sel.category === 'video' || (!sel.category && U.preview.kind === 'video')) ? 'video' : 'audio';
        openConvertDialog(tab);
        return;
      }
      const def = RIGHT_SECTIONS.find((s) => s[0] === id); if (!def) return;
      const key = 'right.' + id;
      openCustomizeDialog({ key, label: def[2], icon: def[1], kind: 'section' });
    });
  }

  function syncRightCollapsed() {
    $$('#rightBody .r-section').forEach((sec) => {
      const id = sec.dataset.rs;
      // Todas as seções iniciam recolhidas: só expandem quando explicitamente abertas (false).
      sec.classList.toggle('collapsed', U.rightSections[id] !== false || (id === 'jobs' && !U.jobs.length));
    });
  }

  function renderRight() {
    const body = $('#rightBody');
    if (!body) return;
    mountRightShell();
    $('#rightPanelIcon').innerHTML = ic('eye');
    if (!body.querySelector('.rail-expand-btn')) {
      const railBtn = document.createElement('button');
      railBtn.type = 'button';
      railBtn.className = 'btn ghost-btn rail-expand-btn';
      railBtn.dataset.expandPanel = 'right';
      railBtn.title = 'Expandir/mostrar painel direito';
      railBtn.innerHTML = ic('chevron-left') + '<span class="ui-text">Expandir painel</span>';
      body.insertBefore(railBtn, body.firstChild);
    }
    syncRightCollapsed();
    renderPreview();
    renderRightFile();
    renderRightDetails();
    renderRightApplication();
    renderRightDisplay();
    renderRightConvert();
    renderRightJobs();
  }

  // ------------------------------------------------------------------ PRÉVIA
  function previewKey() { const p = U.preview; return [p.path || '', p.kind || '', p.nonce || 0].join('|'); }
  function mediaKindOf(entry) {
    if (!entry || entry.isDir) return '';
    if (entry.category === 'image') return 'image';
    if (entry.category === 'video') return 'video';
    if (entry.category === 'audio') return 'audio';
    return 'none';
  }
  function setPreview(entry, opts) {
    const kind = mediaKindOf(entry);
    const path = entry ? entry.path : '';
    if (U.preview.path === path && U.preview.kind === kind && !(opts && opts.force)) { renderRightFile(); return; }
    const p = U.preview;
    p.path = path; p.kind = kind; p.entry = entry || null; p.info = path ? probeOf(path) : null;
    p.playing = false; p.time = 0; p.dur = (p.info && p.info.duration) || 0; p.error = '';
    if (U.preview.fs) exitPreviewFs();
    renderRight();
    if (path && ['image', 'video', 'audio'].includes(kind)) {
      rpc('preview.probe', { path }).then((info) => {
        if (!info) return;
        const merged = Object.assign({}, info);
        if (entry) merged.size = entry.size;
        U.probeCache.set(path, merged);
        if (U.preview.path === path) { U.preview.info = merged; updatePreviewMeta(); renderRightDetails(); const card = $('#grid .card.selected .card-details'); renderRightFile(); }
      }).catch(() => {});
    }
  }
  function clearPreviewIfGone() {
    if (U.preview.path && !selectedEntries().some((e) => e.path === U.preview.path)) {
      const first = selectedEntries()[0];
      if (first) setPreview(first); else if (U.view !== 'files') setPreview(null);
    }
  }

  function renderPreview() {
    const body = $('#previewBody');
    if (!body) return;
    const p = U.preview;
    const key = previewKey();
    if (body.dataset.key !== key) {
      body.dataset.key = key;
      stopAudioViz();
      const entry = p.entry;
      let mediaHtml = '';
      let stageCls = 'preview-stage';
      if (!p.path) {
        mediaHtml = '<div class="preview-empty">' + ic('image') + '<span>Selecione uma imagem, vídeo ou áudio para pré-visualizar.</span></div>';
      } else if (p.kind === 'image') {
        mediaHtml = '<img id="previewImg" src="' + esc(fileUrl(p.path)) + '" alt="' + esc(baseName(p.path)) + '" draggable="false">';
      } else if (p.kind === 'video' || p.kind === 'audio') {
        if (p.kind === 'audio') stageCls += ' audio-mode';
        mediaHtml = (p.kind === 'audio'
            ? '<div class="preview-audio-art">' +
              '<canvas id="previewWave" class="preview-wave" aria-hidden="true"></canvas>' +
              '<div class="preview-audio-info">' +
              '<span class="preview-audio-ico">' + ic('audio') + '</span>' +
              '<span class="preview-audio-name ui-text">' + esc(baseName(p.path)) + '</span>' +
              '<span class="preview-audio-hint">Ondas em tempo real · duplo clique para abrir com...</span>' +
              '</div></div>'
            : '') +
          '<video id="previewVideo" playsinline preload="metadata"></video>' +
          '<div class="preview-empty" id="previewVideoError" hidden>' + (p.kind === 'audio' ? ic('audio') : ic('video')) + '<span>Formato não reproduzível na prévia interna.</span><button type="button" class="btn small" id="pvOpenExternal">' + (p.kind === 'audio' ? 'Abrir com...' : 'Abrir no player do sistema') + '</button></div>';
      } else {
        const iconName = entry ? categoryIcon(entry) : 'file';
        mediaHtml = '<div class="preview-empty">' + ic(iconName) + '<span>Prévia não disponível para <strong>' + esc(baseName(p.path)) + '</strong> (' + esc(CAT_LABEL[entry && entry.category] || 'arquivo') + ').</span><button type="button" class="btn small" id="pvOpenExternal">Abrir com o aplicativo padrão</button></div>';
      }
      const showTransport = p.kind === 'video' || p.kind === 'audio';
      const scaleOpts = [['fill', 'Preencher (cortar)'], ['fit', 'Ajustar (manter proporção)'], ['stretch', 'Esticar'], ['center', 'Centralizar'], ['tile', 'Ladrilhar']];
      const curScale = (U.settings && U.settings.wallpaperScale) || 'fill';
      body.innerHTML =
        '<div class="' + stageCls + '" id="previewStage" data-path="' + esc(p.path) + '" data-kind="' + esc(p.kind) + '">' +
        '<button type="button" class="mini-btn preview-close-btn" id="previewCloseFs" title="Fechar tela cheia (Esc)">' + ic('close') + '</button>' +
        (showTransport ? '<button type="button" class="mini-btn preview-fs-btn" id="previewFsBtn" title="Tela cheia (F11) — mantém os controles e captura de tela">' + ic('fullscreen') + '</button>' : '') +
        mediaHtml + '</div>' +
        '<div class="preview-controls-wrap" id="previewControlsWrap">' +
        (showTransport ? '<div class="preview-progress" id="previewProgress" title="Clique para avançar/voltar"><div class="preview-progress-fill" id="previewProgressFill"></div></div>' +
          '<div class="preview-controls">' +
          '<button type="button" class="mini-btn" id="pvPlay" title="Reproduzir/Pausar (Espaço)">' + ic('play') + '</button>' +
          '<button type="button" class="mini-btn" id="pvStop" title="Parar">' + ic('stop') + '</button>' +
          '<button type="button" class="mini-btn" id="pvMute" title="Mudo">' + ic('mute') + '</button>' +
          '<input type="range" id="pvVolume" min="0" max="100" step="1" title="Volume" style="width:4.2rem">' +
          '<span class="preview-time" id="pvTime">0:00 / 0:00</span>' +
          '<select id="pvSpeed" title="Velocidade de reprodução" style="height:1.7rem;background:var(--bg-input);border:1px solid var(--border-color);border-radius:5px;font-size:.76rem">' +
          [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((v) => '<option value="' + v + '">' + v + '×</option>').join('') + '</select>' +
          '<button type="button" class="mini-btn" id="pvFs2" title="Tela cheia">' + ic('fullscreen') + '</button>' +
          '<button type="button" class="mini-btn" id="pvShot" title="Salvar captura de tela do vídeo">' + ic('camera') + '</button>' +
          '</div>' : '') +
        '<div class="preview-controls" style="margin-top:.35rem">' +
        (p.kind ? '<button type="button" class="btn small accent-btn" id="pvApply" title="Aplicar como papel de parede">' + ic('image') + '<span class="ui-text">Aplicar wallpaper</span></button>' : '') +
        (showTransport ? '<button type="button" class="btn small" id="pvWallStop" title="Encerrar vídeo ao vivo do wallpaper">' + ic('stop') + '<span class="ui-text">Parar vídeo</span></button>' : '') +
        (p.kind ? '<select id="pvScale" class="input" style="width:auto;height:1.85rem;font-size:.8rem" title="Escala do wallpaper">' + scaleOpts.map(([v, l]) => '<option value="' + v + '"' + (v === curScale ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' : '') +
        (p.path && p.kind !== 'image' ? '<button type="button" class="btn small ghost-btn" id="pvOpen" title="' + (p.kind === 'audio' ? 'Abrir com... (escolher player)' : 'Abrir com o app padrão') + '">' + ic('open') + '</button>' : '') +
        '</div>' +
        (p.kind ? '<div class="preview-meta" id="pvMeta"></div>' : '') +
        ((p.kind === 'video' || p.kind === 'audio') ? '<div class="preview-row" style="flex-wrap:wrap;gap:.3rem;margin-top:.4rem" title="Parâmetros usados na conversão rápida e na janela Converter">' +
          '<label>' + ic('sliders') + '</label>' +
          '<select id="pvMode" title="Modo de taxa: VBR (qualidade) ou CBR (taxa fixa)"><option value="vbr">VBR</option><option value="cbr">CBR</option></select>' +
          '<input type="number" id="pvBitrate" min="64" max="60000" step="64" style="width:4.6rem" title="Bitrate (kbps)">' +
          '<span>kbps</span>' +
          (p.kind === 'video' ? '<select id="pvRes" title="Resolução de saída da conversão"><option value="original">Resolução original</option><option value="1080p">1080p</option><option value="720p">720p</option><option value="480p">480p</option></select>' : '') +
          '</div>' : '') +
        '</div>';
      initPreviewMedia();
    }
    updatePreviewControls();
    updatePreviewMeta();
  }

  // Visualizador de ondas do áudio (Canvas + WebAudio AnalyserNode, com fallback animado).
  let audioViz = null;
  let previewAudioCtx = null;
  function stopAudioViz() {
    if (!audioViz) return;
    try { cancelAnimationFrame(audioViz.raf); } catch (_) {}
    try { if (audioViz.src) audioViz.src.disconnect(); } catch (_) {}
    try { if (audioViz.analyser) audioViz.analyser.disconnect(); } catch (_) {}
    audioViz = null;
  }
  function resumePreviewAudio() {
    const ctx = previewAudioCtx || (audioViz && audioViz.ctx);
    if (ctx && ctx.state === 'suspended') { try { const pr = ctx.resume(); if (pr && pr.catch) pr.catch(() => {}); } catch (_) {} }
  }
  function startAudioViz(video) {
    stopAudioViz();
    const canvas = $('#previewWave');
    if (!canvas) return;
    const c2d = canvas.getContext('2d');
    if (!c2d) return;
    let ctx = null, src = null, analyser = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!previewAudioCtx) previewAudioCtx = new AC();
        ctx = previewAudioCtx;
        if (ctx.state === 'suspended') { try { const pr = ctx.resume(); if (pr && pr.catch) pr.catch(() => {}); } catch (_) {} }
        src = ctx.createMediaElementSource(video);
        analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.8;
        src.connect(analyser);
        analyser.connect(ctx.destination);
      }
    } catch (_) {
      // WebAudio indisponível/bloqueado: usa animação simulada.
      try { if (src) src.disconnect(); } catch (__) {}
      analyser = null; src = null;
    }
    const tone = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim() || '#e05a47';
    const levels = new Float32Array(128);
    let fakeT = 0;
    const freq = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    const draw = () => {
      if (!audioViz || audioViz.canvas !== canvas) return;
      const w = canvas.clientWidth || 260, h = canvas.clientHeight || 120;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      c2d.clearRect(0, 0, w, h);
      const playing = !!(video && !video.paused && !video.ended && !video.error);
      if (analyser && freq) {
        try { analyser.getByteFrequencyData(freq); } catch (_) {}
      }
      const bars = Math.max(24, Math.min(120, Math.floor(w / 8)));
      const gap = Math.max(1.5, (w / bars) * 0.32);
      const bw = Math.max(2, (w - gap * (bars - 1)) / bars);
      const mid = h / 2;
      const maxH = Math.max(8, h * 0.78);
      fakeT += 0.06;
      for (let i = 0; i < bars; i++) {
        let target = 0;
        if (analyser && freq) {
          // Distribuição logarítmica: destaca graves/médios e mantém agudos visíveis.
          const t0 = i / bars, t1 = (i + 1) / bars;
          const b0 = Math.min(freq.length - 1, Math.floor(Math.pow(t0, 1.5) * freq.length * 0.72));
          const b1 = Math.max(b0 + 1, Math.min(freq.length, Math.floor(Math.pow(t1, 1.5) * freq.length * 0.72) + 1));
          let sum = 0, n = 0;
          for (let b = b0; b < b1; b++) { sum += freq[b]; n++; }
          target = n ? (sum / n) / 255 : 0;
          target = Math.min(1, Math.pow(target, 1.25) * 1.35);
        } else if (playing) {
          const env = 0.35 + 0.65 * Math.abs(Math.sin(fakeT * (0.6 + (i % 7) * 0.11) + i * 0.43));
          const pulse = 0.55 + 0.45 * Math.abs(Math.sin(fakeT * 0.9 + i * 0.17));
          target = env * pulse * (0.45 + 0.55 * Math.sin((i + 1) / (bars + 1) * Math.PI));
        }
        // Ataque rápido e decaimento suave (sensação de batida).
        const lv = levels[i];
        levels[i] = target > lv ? lv * 0.35 + target * 0.65 : lv * 0.86 + target * 0.14;
        const amp = Math.max(0.03, levels[i]);
        const bh = Math.max(2, amp * maxH);
        const x = i * (bw + gap);
        const y = mid - bh / 2;
        const r = Math.min(bw / 2, bh / 2, 3);
        c2d.globalAlpha = 0.55 + Math.min(0.45, amp);
        c2d.fillStyle = tone;
        c2d.beginPath();
        if (c2d.roundRect) c2d.roundRect(x, y, bw, bh, r);
        else c2d.rect(x, y, bw, bh);
        c2d.fill();
      }
      c2d.globalAlpha = 1;
      audioViz.raf = requestAnimationFrame(draw);
    };
    audioViz = { canvas, video, ctx, src, analyser, raf: requestAnimationFrame(draw) };
  }

  function initPreviewMedia() {
    const p = U.preview;
    stopAudioViz();
    const v = $('#previewVideo');
    if (v && p.path) {
      v.volume = Math.max(0, Math.min(1, (Number(U.settings.volume) || 100) / 100));
      v.muted = !!U.preview.muted;
      v.playbackRate = Number(U.preview.speed) || 1;
      v.src = fileUrl(p.path);
      v.addEventListener('loadedmetadata', () => { U.preview.dur = v.duration || 0; updatePreviewControls(); });
      v.addEventListener('timeupdate', () => { U.preview.time = v.currentTime || 0; updatePreviewControls(); });
      v.addEventListener('play', () => { U.preview.playing = true; if (p.kind === 'audio') resumePreviewAudio(); updatePreviewControls(); });
      v.addEventListener('pause', () => { U.preview.playing = false; updatePreviewControls(); });
      v.addEventListener('ended', () => { U.preview.playing = false; updatePreviewControls(); });
      v.addEventListener('error', () => {
        const err = $('#previewVideoError'); if (err) err.hidden = false;
        const vid = $('#previewVideo'); if (vid) vid.style.display = 'none';
      });
      v.addEventListener('dblclick', () => {
        if (p.kind === 'audio') openWithDialog([p.path], { media: true });
        else enterPreviewFs();
      });
      if (p.kind === 'audio') {
        v.addEventListener('playing', resumePreviewAudio);
        startAudioViz(v);
      }
    }
    bindPreviewControls();
  }

  function bindPreviewControls() {
    const p = U.preview;
    const on = (id, ev, fn) => { const el = $('#' + id); if (el) el.addEventListener(ev, fn); };
    on('pvPlay', 'click', previewTogglePlay);
    on('pvStop', 'click', previewStop);
    on('pvMute', 'click', previewToggleMute);
    on('pvVolume', 'input', (e) => {
      const vol = Number(e.target.value) / 100;
      U.preview.volume = vol;
      const v = $('#previewVideo'); if (v) { v.volume = vol; if (vol > 0 && v.muted) { v.muted = false; U.preview.muted = false; } }
      patchSettings({ volume: Number(e.target.value) }, { silent: true }).then(() => { rpc('wallpaper.setAudio', { volume: Number(e.target.value), muted: !!U.preview.muted }).catch(() => {}); }).catch(() => {});
      updatePreviewControls();
    });
    on('pvSpeed', 'change', (e) => {
      const sp = Number(e.target.value) || 1;
      U.preview.speed = sp;
      const v = $('#previewVideo'); if (v) v.playbackRate = sp;
    });
    on('pvMode', 'change', (e) => { U.preview.mode = e.target.value; updatePreviewMeta(); });
    on('pvBitrate', 'change', (e) => { U.preview.bitrate = Math.max(64, Number(e.target.value) || 6000); });
    on('pvRes', 'change', (e) => { U.preview.resolution = e.target.value; });
    on('pvScale', 'change', async (e) => {
      const scale = e.target.value;
      try { await patchSettings({ wallpaperScale: scale }, { silent: true }); const r = await rpc('wallpaper.setScale', { scale }); toast(r.message || ('Escala: ' + scale), r.ok === false ? 'info' : 'ok'); } catch (err) { toast(err.message, 'error'); }
    });
    on('pvApply', 'click', () => { if (U.preview.path) applyWallpaper(U.preview.path, U.preview.kind === 'video' ? 'video' : 'image').catch((e) => toast(e.message, 'error')); });
    on('pvWallStop', 'click', async () => { try { const r = await rpc('wallpaper.stop'); toast(r.message || 'Vídeo encerrado', 'ok'); U.slideshow.current = null; renderContent(); } catch (e) { toast(e.message, 'error'); } });
    on('pvOpen', 'click', () => { if (U.preview.kind === 'audio') openWithDialog([U.preview.path], { media: true }); else openExternal(U.preview.path); });
    on('pvOpenExternal', 'click', () => { if (U.preview.kind === 'audio') openWithDialog([U.preview.path], { media: true }); else openExternal(U.preview.path); });
    on('pvFs2', 'click', enterPreviewFs);
    on('previewFsBtn', 'click', enterPreviewFs);
    on('previewCloseFs', 'click', exitPreviewFs);
    on('pvShot', 'click', captureFrame);
    const prog = $('#previewProgress');
    if (prog) prog.addEventListener('click', (e) => {
      const v = $('#previewVideo'); if (!v || !isFinite(v.duration)) return;
      const rect = prog.getBoundingClientRect();
      v.currentTime = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * v.duration;
    });
    const img = $('#previewImg');
    if (img) img.addEventListener('dblclick', () => openExternal(p.path));
  }
  function openExternal(path) { if (path) rpc('file.open', { path }).catch((e) => toast(e.message, 'error')); }

  // ------------------------------------------------------------------ ABRIR COM...
  const MEDIA_AUDIO_EXTS = new Set(['mp3', 'aac', 'flac', 'wav', 'ogg', 'opus', 'm4a', 'wma', 'aiff', 'aif', 'alac', 'mid']);
  const MEDIA_VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'avi', 'mov', 'm4v', 'flv', 'wmv', 'mpg', 'mpeg', 'm2ts', '3gp', 'ogv']);
  function openWithIconHtml(app) {
    const icon = app && app.icon ? String(app.icon) : '';
    const fallback = '<span class="ow-ico-fallback">' + ic('app') + '</span>';
    if (!icon) return '<span class="ow-ico">' + fallback + '</span>';
    return '<span class="ow-ico">' + fallback +
      '<img class="theme-ico" src="' + esc(themeIconUrl(icon, 48)) + '" alt="" loading="lazy" decoding="async" onerror="this.remove()"></span>';
  }
  async function openWithDialog(paths, opts) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    if (!list.length) return;
    const first = list[0];
    const ext = String(extOf(baseName(first)) || '').toLowerCase();
    const isAudio = MEDIA_AUDIO_EXTS.has(ext);
    const isVideo = MEDIA_VIDEO_EXTS.has(ext);
    const isMedia = !!(opts && opts.media) || isAudio || isVideo;
    const labelExt = ext ? '.' + ext : 'deste tipo';
    let data;
    try {
      data = await rpc('openwith.apps', { path: first });
    } catch (e) { toast(e.message || String(e), 'error'); return; }
    const apps = (data && data.apps) || [];
    const mime = (data && data.mime) || '';
    const remembered = (U.settings && U.settings.openWith && U.settings.openWith[mime]) || '';
    const preferred = remembered || (data && data.defaultId) || '';
    const matched = apps.filter((a) => a.matches);
    let selected = '';
    if (isMedia && matched.length) {
      selected = (remembered && matched.some((a) => a.id === remembered)) ? remembered : matched[0].id;
    } else if (preferred && apps.some((a) => a.id === preferred)) {
      selected = preferred;
    } else if (apps[0]) {
      selected = apps[0].id;
    }

    const bodyHtml =
      '<div class="ow-file"><span class="ow-file-ico">' + ic(isAudio ? 'audio' : isVideo ? 'video' : 'file') + '</span>' +
      '<div class="ow-file-text"><div class="ow-file-name">' + esc(list.length > 1 ? list.length + ' arquivos selecionados' : baseName(first)) + '</div>' +
      '<div class="ow-file-sub">' + esc(mime || 'tipo desconhecido') + (isMedia ? ' · escolha o player de mídia' : ' · escolha o aplicativo') + '</div></div></div>' +
      '<input id="owSearch" class="input" placeholder="Filtrar aplicativos..." autocomplete="off">' +
      '<div id="owList" class="ow-list" role="listbox" aria-label="Aplicativos"></div>' +
      '<label class="ow-remember"><input type="checkbox" id="owRemember"' + (remembered && remembered === selected ? ' checked' : '') + '>' +
      '<span>' + (isMedia ? 'Lembrar este player' : 'Lembrar esta escolha') + ' para arquivos ' + esc(labelExt) + ' (define como padrão do sistema)</span></label>';

    openModal({
      title: 'Abrir com...', icon: 'open', size: 'narrow',
      bodyHtml,
      footHtml: '<button type="button" class="btn ghost-btn" id="owCancel">Cancelar</button>' +
        '<button type="button" class="btn accent-btn" id="owOpen">' + ic('open') + '<span>Abrir</span></button>',
    });

    const listEl = $('#owList'), searchEl = $('#owSearch'), rememberEl = $('#owRemember'), openBtn = $('#owOpen');
    const syncRemember = () => {
      if (!rememberEl || !mime) return;
      const rem = (U.settings && U.settings.openWith && U.settings.openWith[mime]) || '';
      rememberEl.checked = !!selected && selected === rem;
    };
    const renderList = () => {
      if (!listEl) return;
      const q = (searchEl && searchEl.value || '').trim().toLowerCase();
      const visible = apps.filter((a) => !q || (a.name || '').toLowerCase().includes(q) || (a.comment || '').toLowerCase().includes(q));
      const matches = visible.filter((a) => a.matches);
      const others = visible.filter((a) => !a.matches);
      const groups = [];
      if (q) {
        groups.push(['Resultados', visible]);
      } else {
        if (matches.length) groups.push([isMedia ? 'Players de mídia recomendados' : 'Recomendados para ' + labelExt, matches]);
        if (others.length) groups.push([matches.length ? 'Outros aplicativos' : 'Aplicativos instalados', others]);
      }
      let html = '';
      for (const [title, arr] of groups) {
        if (!arr.length) continue;
        html += '<div class="ow-group">' + esc(title) + '</div>';
        for (const a of arr) {
          const isDefault = data && data.defaultId && a.id === data.defaultId;
          const isRem = remembered && a.id === remembered;
          const badge = isRem ? ' <span class="ow-badge accent">lembrado</span>' : (isDefault ? ' <span class="ow-badge">padrão</span>' : '');
          html += '<button type="button" class="ow-item' + (a.id === selected ? ' selected' : '') + '" data-ow-id="' + esc(a.id) + '" role="option" aria-selected="' + (a.id === selected) + '">' +
            openWithIconHtml(a) +
            '<span class="ow-item-main"><span class="ow-item-name">' + esc(a.name) + badge + '</span>' +
            (a.comment ? '<span class="ow-item-comment">' + esc(a.comment) + '</span>' : '') + '</span>' +
            (a.id === selected ? '<span class="ow-check">' + ic('check') + '</span>' : '') + '</button>';
        }
      }
      if (!html) html = '<div class="ow-empty">' + ic('app') + '<span>' + (apps.length ? 'Nenhum aplicativo corresponde ao filtro.' : 'Nenhum aplicativo instalado encontrado nos atalhos .desktop do sistema.') + '</span></div>';
      listEl.innerHTML = html;
      $$('.ow-item', listEl).forEach((b) => {
        b.onclick = () => { selected = b.dataset.owId; renderList(); syncRemember(); };
        b.ondblclick = () => { selected = b.dataset.owId; doOpen(); };
      });
    };
    const doOpen = async () => {
      if (!selected) { toast('Escolha um aplicativo', 'info'); return; }
      const remember = !!(rememberEl && rememberEl.checked);
      const appObj = apps.find((a) => a.id === selected);
      try {
        const r = await rpc('openwith.open', { paths: list, app: selected, mime, remember });
        if (remember && mime) {
          const map = Object.assign({}, (U.settings && U.settings.openWith) || {});
          map[mime] = selected;
          if (U.settings) U.settings.openWith = map;
          patchSettings({ openWith: { [mime]: selected } }, { silent: true }).catch(() => {});
        }
        closeModal();
        toast((r && r.message) || ('Abrindo com ' + (appObj ? appObj.name : 'aplicativo')), 'ok');
      } catch (e) { toast(e.message || String(e), 'error'); }
    };
    if (searchEl) searchEl.addEventListener('input', renderList);
    const cancelBtn = $('#owCancel'); if (cancelBtn) cancelBtn.onclick = closeModal;
    if (openBtn) openBtn.onclick = async () => {
      openBtn.disabled = true;
      try { await doOpen(); } finally { openBtn.disabled = false; }
    };
    renderList();
  }

  function updatePreviewControls() {
    const p = U.preview;
    const v = $('#previewVideo');
    const play = $('#pvPlay'); if (play) { play.innerHTML = ic(p.playing ? 'pause' : 'play'); play.title = p.playing ? 'Pausar' : 'Reproduzir'; }
    const mute = $('#pvMute'); if (mute) mute.innerHTML = ic((v ? v.muted : p.muted) ? 'mute' : 'volume');
    const vol = $('#pvVolume'); if (vol && document.activeElement !== vol) vol.value = String(Math.round((v ? v.volume : (Number(U.settings.volume) || 100) / 100) * 100));
    const sp = $('#pvSpeed'); if (sp) sp.value = String(p.speed || 1);
    const dur = (v && isFinite(v.duration) && v.duration > 0) ? v.duration : (p.dur || (p.info && p.info.duration) || 0);
    const time = v ? (v.currentTime || 0) : (p.time || 0);
    const timeEl = $('#pvTime'); if (timeEl) timeEl.textContent = fmtTime(time) + ' / ' + fmtTime(dur);
    const fill = $('#previewProgressFill'); if (fill) fill.style.width = dur > 0 ? Math.min(100, (time / dur) * 100) + '%' : '0%';
    const stage = $('#previewStage'); if (stage) { stage.classList.toggle('playing', !!p.playing); }
  }

  function updatePreviewMeta() {
    const el = $('#pvMeta');
    if (!el) return;
    const p = U.preview, info = p.info;
    if (!p.path) { el.innerHTML = ''; return; }
    if (!info) { el.innerHTML = '<span class="hint">' + ic('clock') + ' Lendo metadados…</span>'; return; }
    const bits = [];
    if (info.width && info.height) bits.push(info.width + '×' + info.height);
    if (info.fps) bits.push(Number(info.fps).toFixed(2).replace('.', ',') + ' fps');
    if (info.duration) bits.push(fmtTime(info.duration));
    if (info.bitrate) bits.push(fmtBitrate(info.bitrate));
    if (info.codec) bits.push(String(info.codec).toUpperCase());
    if (info.audioCodec) bits.push('áudio ' + String(info.audioCodec).toUpperCase() + (info.sampleRate ? ' ' + (info.sampleRate / 1000).toFixed(1).replace('.', ',') + ' kHz' : ''));
    let modeTxt = '';
    if (info.bitrate && info.duration && p.entry && p.entry.size) {
      const avg = (p.entry.size * 8) / info.duration;
      const diff = Math.abs(avg - info.bitrate) / info.bitrate;
      modeTxt = diff < 0.03 ? 'CBR (estimado)' : 'VBR (estimado)';
    }
    el.innerHTML = '<span class="tag accent">' + ic(p.kind === 'video' ? 'video' : p.kind === 'audio' ? 'audio' : 'image') + '</span>' +
      bits.map((b) => '<span class="tag">' + esc(b) + '</span>').join('') + (modeTxt ? '<span class="tag ok">' + modeTxt + '</span>' : '');
    const modeSel = $('#pvMode'); if (modeSel && !modeSel.dataset.touched) modeSel.value = U.preview.mode || 'vbr';
    const br = $('#pvBitrate'); if (br && !br.dataset.touched) { br.value = String(Math.round((info.bitrate || 6000000) / 1000)); U.preview.bitrate = Number(br.value); }
    const res = $('#pvRes'); if (res && !res.dataset.touched) res.value = U.preview.resolution || 'original';
  }

  function previewTogglePlay() {
    const v = $('#previewVideo'); if (!v) return;
    if (v.paused) { resumePreviewAudio(); const pr = v.play(); if (pr && pr.catch) pr.catch((e) => { toast('Não foi possível reproduzir: ' + (e.message || 'formato não suportado'), 'error'); }); }
    else v.pause();
  }
  function previewPlay() { const v = $('#previewVideo'); if (v && v.paused) { resumePreviewAudio(); const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } }
  function previewStop() { const v = $('#previewVideo'); if (!v) return; v.pause(); try { v.currentTime = 0; } catch (_) {} U.preview.time = 0; updatePreviewControls(); }
  function previewToggleMute() {
    const v = $('#previewVideo');
    U.preview.muted = !(v ? v.muted : U.preview.muted);
    if (v) v.muted = U.preview.muted;
    patchSettings({ muted: U.preview.muted }, { silent: true }).then(() => rpc('wallpaper.setAudio', { volume: Number(U.settings.volume) || 100, muted: U.preview.muted }).catch(() => {})).catch(() => {});
    updatePreviewControls();
  }
  function enterPreviewFs() {
    const stage = $('#previewStage'), wrap = $('#previewControlsWrap');
    if (!stage || !U.preview.path || !['video', 'audio', 'image'].includes(U.preview.kind)) return;
    if (U.preview.fs) return;
    U.preview.fs = true;
    stage.classList.add('fs');
    if (wrap) { stage.appendChild(wrap); wrap.classList.add('in-fs'); }
    if (document.fullscreenElement == null) { /* usa tela cheia interna (CSS) — não depende do gerenciador de janelas */ }
    const fsBtn = $('#previewFsBtn'); if (fsBtn) fsBtn.innerHTML = ic('fullscreen-exit');
  }
  function exitPreviewFs() {
    if (!U.preview.fs) return;
    U.preview.fs = false;
    const stage = $('#previewStage'), wrap = $('#previewControlsWrap'), body = $('#previewBody');
    if (stage) stage.classList.remove('fs');
    if (wrap && body) { wrap.classList.remove('in-fs'); body.appendChild(wrap); }
    const fsBtn = $('#previewFsBtn'); if (fsBtn) fsBtn.innerHTML = ic('fullscreen');
  }
  async function captureFrame() {
    const p = U.preview;
    if (!p.path || (p.kind !== 'video' && p.kind !== 'audio')) { toast('Abra um vídeo para capturar um quadro', 'info'); return; }
    try {
      const r = await rpc('preview.capture', { path: p.path, time: Number(p.time) || 0 });
      toast(r.message || 'Captura salva', 'ok');
      setStatusFlash('Captura salva');
      setTimeout(() => setStatusFlash(''), 3000);
    } catch (e) { toast(e.message, 'error'); }
  }
  async function toggleFullscreen() {
    const fs = $('#app');
    const active = document.fullscreenElement || document.webkitFullscreenElement;
    try {
      if (active) await (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen());
      else if (fs.requestFullscreen) await fs.requestFullscreen();
      else if (fs.webkitRequestFullscreen) fs.webkitRequestFullscreen();
      else { U.menuHidden = !U.menuHidden; applyVisualSettings(); renderMenus(); }
    } catch (e) { U.menuHidden = !U.menuHidden; applyVisualSettings(); renderMenus(); }
  }

  // ------------------------------------------------------------------ ARQUIVO / DETALHES
  function currentSelectedEntry() { const list = selectedEntries(); return list[0] || null; }
  function renderRightFile() {
    const el = $('#fileBody'), hint = $('#rhint-file');
    if (!el) return;
    const entry = currentSelectedEntry();
    if (!entry) {
      el.innerHTML = '<div class="side-empty">Nenhum arquivo selecionado. Clique em um item para ver nome, caminho e detalhes.</div>';
      if (hint) hint.textContent = '';
      return;
    }
    const parts = nameParts(entry);
    const rfKey = (entry.isDir ? 'folder.' : 'file.') + entry.path;
    const rfIcon = ovIcon(rfKey, categoryIcon(entry));
    const rfLabel = (U.settings && U.settings.labelOverrides && U.settings.labelOverrides[rfKey]) || '';
    if (hint) hint.textContent = entry.isDir ? 'pasta' : (entry.ext ? '.' + entry.ext : 'arquivo');
    el.innerHTML = '<div class="file-title"><span class="ft-icon">' + renderIcon(rfIcon) + '</span><div class="ft-text">' +
      '<div class="ft-name">' + esc(rfLabel || parts.stem) + (!rfLabel && parts.ext ? '<span class="card-ext">' + esc(parts.ext) + '</span>' : '') + '</div>' +
      '<div class="ft-sub">' + esc(entry.path) + '</div></div></div>' +
      '<div class="chips-row" style="margin-top:.45rem"><span class="tag accent">' + esc(CAT_LABEL[entry.category] || (entry.isDir ? 'Pasta' : 'Arquivo')) + '</span>' +
      (!entry.isDir ? '<span class="tag">' + humanSize(entry.size) + '</span>' : '') +
      '<span class="tag">' + fmtDate(entry.modified) + '</span>' +
      (entry.isDir ? '<button type="button" class="btn small" id="rfOpenDir">' + ic('folder-open') + '<span class="ui-text">Abrir pasta</span></button>' : '') +
      '<button type="button" class="btn small ghost-btn" id="rfOpen">' + ic('open') + '<span class="ui-text">Abrir</span></button>' +
      '<button type="button" class="btn small ghost-btn" id="rfRename">' + ic('rename') + '<span class="ui-text">Renomear</span></button>' +
      '</div>';
    const b1 = $('#rfOpenDir', el); if (b1) b1.onclick = () => navigateTo(entry.path);
    const b2 = $('#rfOpen', el); if (b2) b2.onclick = () => entry.isDir ? navigateTo(entry.path) : openExternal(entry.path);
    const b3 = $('#rfRename', el); if (b3) b3.onclick = () => renameEntryDialog(entry);
  }

  function renderRightDetails() {
    const el = $('#detailsBody'), hint = $('#rhint-details');
    if (!el) return;
    const entry = currentSelectedEntry();
    if (!entry) { el.innerHTML = '<div class="side-empty">Selecione um arquivo para ver os detalhes.</div>'; if (hint) hint.textContent = ''; return; }
    const info = probeOf(entry.path) || (U.preview.path === entry.path ? U.preview.info : null);
    if (hint) hint.textContent = info && info.width ? info.width + '×' + info.height : '';
    const rows = [
      ['Tipo', CAT_LABEL[entry.category] || 'Arquivo'],
      ['Tamanho', entry.isDir ? '—' : humanSize(entry.size) + ' (' + (entry.size || 0).toLocaleString('pt-BR') + ' bytes)'],
      ['Modificado', fmtDate(entry.modified)],
      ['Pasta', parentOf(entry.path)],
    ];
    if (entry.isDir) rows.splice(1, 0, ['Itens', String(entry.children || '—')]);
    if (info) {
      if (info.width && info.height) rows.push(['Resolução', info.width + ' × ' + info.height]);
      if (info.duration) rows.push(['Duração', fmtTime(info.duration)]);
      if (info.fps) rows.push(['FPS', Number(info.fps).toFixed(2).replace('.', ',')]);
      if (info.codec) rows.push(['Codec', info.codec.toUpperCase()]);
      if (info.audioCodec) rows.push(['Áudio', info.audioCodec.toUpperCase() + (info.sampleRate ? ' · ' + info.sampleRate + ' Hz' : '') + (info.channels ? ' · ' + info.channels + 'ch' : '')]);
      if (info.bitrate) rows.push(['Bitrate', fmtBitrate(info.bitrate)]);
      if (info.pixFmt) rows.push(['Pix fmt', info.pixFmt]);
    }
    if (entry.symlink) rows.push(['Link simbólico', 'Sim']);
    el.innerHTML = '<div class="kv">' + rows.map(([k, v]) => '<span class="k">' + esc(k) + '</span><span class="v">' + esc(v) + '</span>').join('') + '</div>' +
      '<div style="display:flex;gap:.3rem;margin-top:.5rem;flex-wrap:wrap"><button type="button" class="btn small ghost-btn" id="rdProps">' + ic('info') + '<span class="ui-text">Propriedades completas</span></button>' +
      '<button type="button" class="btn small ghost-btn" id="rdCopyPath">' + ic('copy') + '<span class="ui-text">Copiar caminho</span></button></div>';
    const bp = $('#rdProps', el); if (bp) bp.onclick = () => loadProperties(entry.path);
    const bc = $('#rdCopyPath', el); if (bc) bc.onclick = () => copyText(entry.path);
  }

  // ------------------------------------------------------------------ APLICAÇÃO (monitores / workspaces)
  async function loadApplicationInfo() {
    try { const r = await rpc('monitors.list'); U.monitors = r.monitors || []; } catch (_) { U.monitors = U.monitors || []; }
    try { U.workspaces = await rpc('workspaces.list'); } catch (_) { U.workspaces = null; }
    renderRightApplication();
  }
  function renderRightApplication() {
    const el = $('#appBody'), hint = $('#rhint-app');
    if (!el) return;
    const st = U.settings || {};
    const monitors = U.monitors || [{ index: 0, label: 'Monitor principal', connector: 'monitor-0', width: 0, height: 0, primary: true }];
    const selected = Array.isArray(st.monitors) ? st.monitors : [];
    const selectedMonitors = selected.length ? selected : [];
    if (hint) hint.textContent = selectedMonitors.length ? selectedMonitors.length + ' monitor(es)' : 'todos';
    const mode = st.applyMode || 'all';
    const wsText = U.workspaces && U.workspaces.note ? U.workspaces.note : '';
    el.innerHTML =
      '<div class="field"><span>Aplicar em</span><div class="seg" id="applyModeSeg">' +
      [['all', 'Todos'], ['monitor', 'Monitor'], ['workspace', 'Área de trabalho']].map(([v, l]) => '<button type="button" data-applymode="' + v + '" class="' + (mode === v ? 'active' : '') + '">' + ic(v === 'all' ? 'all-monitors' : v === 'monitor' ? 'monitor' : 'workspace') + '<span class="ui-text">' + l + '</span></button>').join('') +
      '</div></div>' +
      '<div class="field"><span>Monitores (vídeo ao vivo por monitor)</span><div class="monitor-list" id="monitorList">' +
      '<label class="monitor-opt"><input type="checkbox" data-monitor="all"' + (selectedMonitors.length === 0 ? ' checked' : '') + '><span class="mon-name"><strong>Todos os monitores</strong></span></label>' +
      monitors.map((m) => '<label class="monitor-opt"><input type="checkbox" data-monitor="' + m.index + '"' + (selectedMonitors.includes(m.index) ? ' checked' : '') + '><span class="mon-name">' + esc(m.label || ('Monitor ' + (m.index + 1))) + (m.primary ? ' <span class="tag accent">principal</span>' : '') + '</span><span class="mon-meta">' + (m.width ? m.width + '×' + m.height : m.connector || '') + '</span></label>').join('') +
      '</div></div>' +
      '<div class="field"><span>Áreas de trabalho</span><div class="hint">' + ic('workspace') + ' ' + esc(wsText || 'O GNOME aplica o mesmo papel de parede em todas as áreas de trabalho.') + '</div></div>' +
      '<div class="field"><span>Velocidade do vídeo no wallpaper</span><div class="field-row"><input type="range" id="wpSpeed" min="0.25" max="3" step="0.25" value="' + (Number(st.speed) || 1) + '" style="flex:1"><span class="val" id="wpSpeedVal">' + (Number(st.speed) || 1).toFixed(2).replace('.', ',') + '×</span></div></div>' +
      '<div class="preview-controls"><button type="button" class="btn small accent-btn" id="appApplyBtn">' + ic('image') + '<span class="ui-text">Aplicar selecionado</span></button>' +
      '<button type="button" class="btn small" id="appStopBtn">' + ic('stop') + '<span class="ui-text">Parar vídeo</span></button>' +
      '<button type="button" class="btn small ghost-btn" id="appRefreshBtn" title="Atualizar monitores">' + ic('refresh') + '</button></div>' +
      '<div class="hint" id="wallStatusHint"></div>';
    $$('[data-applymode]', el).forEach((b) => b.onclick = () => patchSettings({ applyMode: b.dataset.applymode }));
    $$('[data-monitor]', el).forEach((cb) => cb.onchange = async () => {
      let list;
      if (cb.dataset.monitor === 'all') { list = cb.checked ? [] : monitors.map((m) => m.index); }
      else {
        const cur = new Set(selectedMonitors);
        if (cb.checked) cur.add(Number(cb.dataset.monitor)); else cur.delete(Number(cb.dataset.monitor));
        list = Array.from(cur);
      }
      try {
        const r = await rpc('wallpaper.setMonitors', { monitors: list });
        U.settings.monitors = list;
        toast(r.message || 'Monitores atualizados', r.ok === false ? 'info' : 'ok');
        if (r.ok === false) toast('A extensão em execução pode precisar de reinício de sessão para trocar monitores ao vivo', 'info');
      } catch (e) { toast(e.message, 'error'); }
      renderRightApplication();
    });
    const sp = $('#wpSpeed', el);
    if (sp) {
      sp.oninput = () => { $('#wpSpeedVal').textContent = Number(sp.value).toFixed(2).replace('.', ',') + '×'; };
      sp.onchange = async () => {
        const v = Number(sp.value) || 1;
        try { const r = await rpc('wallpaper.setSpeed', { speed: v }); U.settings.speed = v; toast(r.message || ('Velocidade: ' + v + '×'), r.appliedLive ? 'ok' : 'info'); } catch (e) { toast(e.message, 'error'); }
      };
    }
    const ab = $('#appApplyBtn', el); if (ab) ab.onclick = () => {
      if (!U.preview.path || !['image', 'video'].includes(U.preview.kind)) { toast('Selecione uma imagem ou um vídeo para aplicar', 'info'); return; }
      applyWallpaper(U.preview.path, U.preview.kind).catch((e) => toast(e.message, 'error'));
    };
    const sb = $('#appStopBtn', el); if (sb) sb.onclick = () => rpc('wallpaper.stop').then((r) => { toast(r.message || 'Vídeo encerrado', 'ok'); U.slideshow.current = null; renderContent(); }).catch((e) => toast(e.message, 'error'));
    const rb = $('#appRefreshBtn', el); if (rb) rb.onclick = loadApplicationInfo;
    refreshWallStatus(false);
  }
  function paintWallStatus(s) {
    const el = $('#wallStatusHint'); if (!el) return;
    if (!s) { el.textContent = ''; return; }
    const active = s.active;
    const inst = s.installed, en = s.enabled;
    el.innerHTML = '<span class="status-dot ' + (active ? 'ok' : (inst && en ? 'warn' : 'accent')) + '"></span> ' +
      (active ? 'Extensão de vídeo ativa.' : (inst && en ? 'Extensão instalada, mas inativa (reinicie a sessão se acabou de atualizar).' : 'Suporte a vídeo não instalado/ativo — imagens funcionam via gsettings.')) +
      (s.state ? ' <span class="hint">' + esc(String(s.state).slice(0, 160)) + '</span>' : '');
  }
  async function refreshWallStatus(force) {
    const el = $('#wallStatusHint'); if (!el) return;
    const now = Date.now();
    if (!force && U.wallStatus && now - U.wallStatus.at < 15000) { paintWallStatus(U.wallStatus.data); return; }
    try {
      const s = await rpc('wallpaper.status');
      U.wallStatus = { at: Date.now(), data: s };
      paintWallStatus(s);
    } catch (_) { el.textContent = ''; }
  }

  async function applyWallpaper(path, kind) {
    const st = U.settings || {};
    const scale = st.wallpaperScale || 'fill';
    const monitors = Array.isArray(st.monitors) ? st.monitors : [];
    setStatusFlash('Aplicando wallpaper…');
    try {
      const res = await rpc('wallpaper.apply', { path, kind: kind === 'video' ? 'video' : 'image', scale, hwdec: st.hwdec, monitors });
      toast(res.message || 'Wallpaper aplicado', res.ok === false ? 'error' : 'ok');
      if (res.ok) {
        U.slideshow.current = path;
        if (kind === 'video') { const v = $('#previewVideo'); if (v) { v.muted = !!st.muted; v.volume = (Number(st.volume) || 100) / 100; } }
        refreshWallStatus(true); renderContent();
        if (res.requiresSessionRestart) toast('Reinicie a sessão (logout/login) para ativar o suporte a vídeo.', 'info');
      }
    } finally { setStatusFlash(''); }
  }

  // ------------------------------------------------------------------ EXIBIÇÃO (slideshow)
  function renderRightDisplay() {
    const el = $('#displayBody'), hint = $('#rhint-display');
    if (!el) return;
    const ss = U.slideshow;
    const folders = ((U.settings && U.settings.folders) || []).filter(Boolean);
    if (hint) hint.textContent = ss.on ? 'ativo' : '';
    el.innerHTML =
      '<div class="field"><span>Modo de exibição automática</span><select id="ssMode" class="input">' +
      [['auto', 'Automática (sequência mista)'], ['random', 'Aleatório'], ['alpha', 'Alfabética'], ['interval', 'Por intervalo fixo']].map(([v, l]) => '<option value="' + v + '"' + (ss.mode === v ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select></div>' +
      '<div class="field"><span>Intervalo entre trocas</span><div class="field-row"><input type="number" id="ssInterval" class="input" min="5" max="86400" step="5" value="' + (Number(ss.interval) || 60) + '" style="width:6rem"><span class="hint">segundos</span></div></div>' +
      '<div class="field"><span>Pastas usadas (' + folders.length + ')</span><div class="hint">' + (folders.length ? folders.map((f) => esc(baseName(f) || f)).join(' · ') : 'Nenhuma pasta adicionada. Use "Adicionar pasta" no painel esquerdo.') + '</div></div>' +
      '<div class="preview-controls">' +
      '<button type="button" class="btn small ' + (ss.on ? 'danger-btn' : 'accent-btn') + '" id="ssToggle">' + ic(ss.on ? 'stop' : 'play') + '<span class="ui-text">' + (ss.on ? 'Parar exibição' : 'Iniciar exibição') + '</span></button>' +
      '<button type="button" class="btn small" id="ssNext" title="Aplicar próximo item agora">' + ic('arrow-right') + '<span class="ui-text">Próximo</span></button>' +
      '</div>' +
      '<div class="hint">A troca automática usa as imagens e vídeos das pastas adicionadas e aplica como wallpaper (imagens via gsettings, vídeos via extensão GNOME).</div>';
    const mode = $('#ssMode', el); mode.onchange = async () => { U.slideshow.mode = mode.value; await saveSlideshowSettings(); };
    const iv = $('#ssInterval', el); iv.onchange = async () => { U.slideshow.interval = Math.max(5, Number(iv.value) || 60); await saveSlideshowSettings(); if (U.slideshow.on) startSlideshow(true); };
    const tg = $('#ssToggle', el); tg.onclick = () => U.slideshow.on ? stopSlideshow() : startSlideshow();
    const nx = $('#ssNext', el); nx.onclick = () => slideshowNext(true);
  }
  async function saveSlideshowSettings() {
    const ss = U.slideshow;
    try { await patchSettings({ slideshow: { enabled: ss.on, mode: ss.mode === 'auto' ? 'all' : ss.mode, shuffle: ss.mode === 'random', interval: ss.interval } }, { silent: true }); } catch (_) {}
    renderRightDisplay(); renderStatus();
  }
  async function buildSlideshowPlaylist() {
    const folders = ((U.settings && U.settings.folders) || []).filter(Boolean);
    const seen = new Set(); const items = [];
    for (const folder of folders) {
      for (const cat of ['image', 'video']) {
        try {
          const r = await rpc('dir.category', { path: folder, category: cat, limit: 300 });
          for (const e of r.entries || []) { if (!seen.has(e.path)) { seen.add(e.path); items.push(e); } }
        } catch (_) {}
      }
    }
    return items;
  }
  async function startSlideshow(restart) {
    const ss = U.slideshow;
    if (!restart) {
      const items = await buildSlideshowPlaylist();
      if (!items.length) { toast('Nenhuma imagem ou vídeo encontrado nas pastas adicionadas. Adicione uma pasta com mídias.', 'info'); return; }
      let order = items.slice();
      if (ss.mode === 'random') { for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } }
      else if (ss.mode === 'alpha') order.sort((a, b) => localeCmp(a.name, b.name));
      else order.sort((a, b) => { const ca = a.category === 'image' ? 0 : 1, cb = b.category === 'image' ? 0 : 1; return ca - cb || localeCmp(a.name, b.name); });
      ss.order = order; ss.index = 0; ss.on = true;
    }
    if (ss.timer) clearInterval(ss.timer);
    ss.timer = setInterval(() => slideshowNext(false), Math.max(5, ss.interval) * 1000);
    await saveSlideshowSettings();
    if (!restart) { await slideshowNext(false); toast('Exibição automática iniciada (' + ss.order.length + ' itens, ' + ss.interval + 's)', 'ok'); }
  }
  function stopSlideshow() {
    const ss = U.slideshow;
    ss.on = false; if (ss.timer) clearInterval(ss.timer); ss.timer = null;
    saveSlideshowSettings(); renderContent(); toast('Exibição automática parada', 'info');
  }
  async function slideshowNext(manual) {
    const ss = U.slideshow;
    if (!ss.order.length) { if (manual) { const items = await buildSlideshowPlaylist(); if (!items.length) { toast('Nenhuma mídia nas pastas adicionadas', 'info'); return; } ss.order = items; ss.index = 0; } else return; }
    if (ss.index >= ss.order.length) { ss.index = 0; if (ss.mode === 'random') { for (let i = ss.order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ss.order[i], ss.order[j]] = [ss.order[j], ss.order[i]]; } } }
    const item = ss.order[ss.index++];
    if (!item) return;
    try { await applyWallpaper(item.path, item.category === 'video' ? 'video' : 'image'); } catch (e) { toast(e.message, 'error'); }
  }

  // ------------------------------------------------------------------ CONVERTER (resumo no painel)
  function renderRightConvert() {
    const el = $('#convertBody'), hint = $('#rhint-convert');
    if (!el) return;
    const st = U.settings || {};
    if (hint) hint.textContent = (st.convertAudio || 'mp3').toUpperCase() + ' / ' + (st.convertVideo || 'mp4').toUpperCase();
    el.innerHTML =
      '<div class="hint">Ações rápidas para o arquivo selecionado. Clique com o botão direito nesta seção para abrir a janela completa de conversão (abas Áudio e Vídeo, qualidade, CBR/VBR, resolução).</div>' +
      '<div class="quick-grid">' +
      '<button type="button" class="btn small" id="qcAudio" title="Converter o áudio selecionado para ' + esc((st.convertAudio || 'mp3').toUpperCase()) + '">' + ic('audio') + '<span class="ui-text">→ ' + esc((st.convertAudio || 'mp3').toUpperCase()) + '</span></button>' +
      '<button type="button" class="btn small" id="qcVideo" title="Converter o vídeo selecionado para ' + esc((st.convertVideo || 'mp4').toUpperCase()) + '">' + ic('video') + '<span class="ui-text">→ ' + esc((st.convertVideo || 'mp4').toUpperCase()) + '</span></button>' +
      '<button type="button" class="btn small" id="qcVideoWebm">' + ic('convert') + '<span class="ui-text">Vídeo → WEBM</span></button>' +
      '<button type="button" class="btn small" id="qcAudioFlac">' + ic('wave') + '<span class="ui-text">Áudio → FLAC</span></button>' +
      '</div>' +
      '<button type="button" class="btn small wide ghost-btn" id="qcOpen" style="margin-top:.35rem">' + ic('sliders') + '<span class="ui-text">Abrir janela de conversão…</span></button>';
    $('#qcAudio', el).onclick = () => quickConvert('audio');
    $('#qcVideo', el).onclick = () => quickConvert('video');
    $('#qcVideoWebm', el).onclick = () => quickConvert('video', { format: 'webm' });
    $('#qcAudioFlac', el).onclick = () => quickConvert('audio', { format: 'flac' });
    $('#qcOpen', el).onclick = () => openConvertDialog('audio');
  }
  async function quickConvert(kind, overrides) {
    const entry = currentSelectedEntry() || (U.preview.path ? { path: U.preview.path, name: baseName(U.preview.path), category: U.preview.kind } : null);
    if (!entry || entry.isDir) { toast('Selecione um arquivo de áudio ou vídeo primeiro', 'info'); return; }
    const st = U.settings || {};
    try {
      let r;
      if (kind === 'audio') {
        const format = (overrides && overrides.format) || st.convertAudio || 'mp3';
        r = await rpc('convert.audio', { input: entry.path, format, bitrate: Number(st.convertBitrate) > 0 && Number(st.convertBitrate) <= 512 ? Number(st.convertBitrate) : 192 });
      } else {
        const format = (overrides && overrides.format) || st.convertVideo || 'mp4';
        r = await rpc('convert.video', { input: entry.path, format, mode: st.convertMode === 'cbr' ? 'cbr' : 'vbr', crf: Number(st.convertQuality) || 23, bitrate: Number(st.convertBitrate) || 6000, resolution: st.convertResolution || 'original', audioBitrate: 192, fps: 0 });
      }
      toast(r.message || 'Conversão iniciada', 'ok');
      U.jobsOpen = true; loadJobs(); startJobsPolling();
    } catch (e) { toast(e.message, 'error'); }
  }

  // ------------------------------------------------------------------ TAREFAS / JOBS
  function jobsRunning() { return U.jobs.some((j) => j.status === 'running'); }
  async function loadJobs() {
    try { const r = await rpc('jobs.list'); U.jobs = r.jobs || []; } catch (_) {}
    renderRightJobs(); renderStatus();
    if (U.view === 'jobs') renderJobsInContent();
    if (U.jobsOpen) updateJobsModal();
    if (jobsRunning()) startJobsPolling();
  }
  function startJobsPolling() {
    if (U.timers.jobs) return;
    U.timers.jobs = setInterval(() => {
      loadJobs().then(() => { if (!jobsRunning()) { clearInterval(U.timers.jobs); U.timers.jobs = null; } });
    }, 1200);
  }
  function jobHtml(j, compact) {
    const pct = j.status === 'done' ? 100 : Math.round(Math.max(0, Math.min(1, j.progress || 0)) * 100);
    const jobIcon = j.kind === 'copy' ? 'copy' : j.kind === 'move' ? 'move' : 'convert';
    const statusIcon = j.status === 'done' ? 'check' : j.status === 'error' ? 'info' : jobIcon;
    const cls = j.status === 'done' ? 'badge-ok' : j.status === 'error' ? 'badge-danger' : 'badge-warn';
    return '<div class="job-row" data-job="' + j.id + '"><div class="job-top"><span style="display:inline-flex;align-items:center;gap:.35rem;min-width:0"><span class="' + cls + '">' + ic(statusIcon) + '</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + esc(j.label) + '">' + esc(j.label) + '</span></span><span class="hint">' + (j.status === 'running' ? pct + '%' : j.status === 'done' ? 'concluído' : 'erro') + '</span></div>' +
      '<div class="progress-bar"><div class="progress-fill" style="width:' + Math.max(j.status === 'error' ? 100 : pct, j.status === 'running' ? 3 : 0) + '%;' + (j.status === 'error' ? 'background:var(--danger)' : j.status === 'done' ? 'background:var(--ok)' : '') + '"></div></div>' +
      '<div class="job-msg">' + esc(j.message || '') + (compact ? '' : '<br>→ ' + esc(j.output || '')) + '</div></div>';
  }
  function renderRightJobs() {
    const el = $('#jobsBody'); if (!el) return;
    const hint = $('#rhint-jobs');
    const list = U.jobs.slice().reverse().slice(0, 8);
    if (hint) hint.textContent = U.jobs.length ? U.jobs.length + '' : '';
    if (!U.jobs.length) { el.innerHTML = '<div class="side-empty">Nenhuma conversão iniciada. Use a seção Converter ou o menu de contexto de um arquivo.</div>'; return; }
    el.innerHTML = list.map((j) => jobHtml(j, true)).join('') + '<div class="preview-controls"><button type="button" class="btn small ghost-btn" id="jobsOpenBtn">' + ic('list') + '<span class="ui-text">Ver todas as tarefas</span></button><button type="button" class="btn small ghost-btn" id="jobsClearBtn">' + ic('trash') + '<span class="ui-text">Limpar concluídas</span></button></div>';
    $('#jobsOpenBtn', el).onclick = () => { U.jobsOpen = true; openJobsModal(); };
    $('#jobsClearBtn', el).onclick = () => rpc('jobs.clear').then(() => loadJobs()).catch((e) => toast(e.message, 'error'));
  }
  function renderJobsInContent() {
    $('#grid').innerHTML = '';
    const rows = $('#rows'); rows.hidden = false;
    if (!U.jobs.length) { rows.innerHTML = ''; showEmpty('convert', 'Nenhuma tarefa', 'As conversões de áudio e vídeo aparecem aqui com o progresso.', []); return; }
    showEmptyHide();
    rows.innerHTML = '<div class="row-card" style="background:transparent;border-style:dashed"><div class="row-icon">' + ic('convert') + '</div><div class="row-main"><div class="row-title">Conversões em segundo plano</div><div class="row-sub">O ffmpeg roda em threads separadas; você pode continuar usando o app.</div></div><div class="row-actions"><button type="button" class="btn small ghost-btn" data-jobs-refresh>' + ic('refresh') + '</button><button type="button" class="btn small danger-btn" data-jobs-clear>' + ic('trash') + '<span class="ui-text">Limpar concluídas</span></button></div></div>' +
      U.jobs.slice().reverse().map((j) => jobHtml(j, false)).join('');
    const rf = $('[data-jobs-refresh]', rows); if (rf) rf.onclick = loadJobs;
    const cl = $('[data-jobs-clear]', rows); if (cl) cl.onclick = () => rpc('jobs.clear').then(() => loadJobs()).catch((e) => toast(e.message, 'error'));
  }
  function openJobsModal() {
    U.jobsOpen = true;
    openModal({ title: 'Tarefas em segundo plano', icon: 'convert', size: 'wide', bodyHtml: '<div id="jobsModalBody"></div>', footHtml: '<button type="button" class="btn ghost-btn" id="jobsModalClear">Limpar concluídas</button><button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>', onClose: () => { U.jobsOpen = false; } });
    $('#jobsModalClear').onclick = () => rpc('jobs.clear').then(() => { updateJobsModal(); loadJobs(); }).catch((e) => toast(e.message, 'error'));
    updateJobsModal(); loadJobs();
  }
  function updateJobsModal() {
    const el = $('#jobsModalBody'); if (!el) return;
    el.innerHTML = U.jobs.length ? '<div class="list-rows">' + U.jobs.slice().reverse().map((j) => jobHtml(j, false)).join('') + '</div>' : '<div class="side-empty">Nenhuma tarefa.</div>';
  }

  // ------------------------------------------------------------------ MENU DE CONTEXTO
  function closeContextSubs() { $$('.context-menu.sub').forEach((el) => el.remove()); }
  function closeContext() {
    const el = $('#contextMenu');
    if (!el) return;
    el.classList.remove('open'); el.innerHTML = '';
    closeContextSubs();
    U.ctx = null;
    U.ctxPinned = false;
  }
  function fillContext(el, items, x, y) {
    el.innerHTML = '';
    for (const it of items) {
      if (!it) continue;
      if (it.separator) { const s = document.createElement('div'); s.className = 'ctx-sep'; el.appendChild(s); continue; }
      if (it.header) { const h = document.createElement('div'); h.className = 'ctx-label'; h.textContent = it.header; el.appendChild(h); continue; }
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ctx-item' + (it.danger ? ' danger' : ''); b.disabled = !!it.disabled;
      b.innerHTML = (it.icon ? '<span style="display:inline-flex">' + ic(it.icon) + '</span>' : '') + '<span style="flex:1">' + esc(it.label) + '</span>' + (it.keys ? '<span class="muted-shortcut">' + esc(it.keys) + '</span>' : '') + (it.children ? '<span class="ctx-sub">' + ic('chevron-right') + '</span>' : '');
      if (it.children) {
        const openSub = (pin) => {
          closeContextSubs();
          if (b.disabled) return;
          U.ctxPinned = !!pin;
          const sub = document.createElement('div');
          sub.className = 'context-menu open sub';
          fillContext(sub, typeof it.children === 'function' ? it.children() : it.children, 0, 0);
          document.body.appendChild(sub);
          const r = b.getBoundingClientRect();
          const w = sub.offsetWidth, h = sub.offsetHeight;
          let left = r.right + 2; if (left + w > innerWidth - 6) left = Math.max(6, r.left - w - 2);
          let top = r.top - 4; if (top + h > innerHeight - 6) top = Math.max(6, innerHeight - h - 6);
          sub.style.left = left + 'px'; sub.style.top = top + 'px';
        };
        b.addEventListener('mouseenter', () => { if (!U.ctxPinned) openSub(false); });
        // Clique fixa o submenu aberto até o usuário interagir (clique fora/ação/Esc).
        b.addEventListener('click', (e) => { e.stopPropagation(); openSub(true); });
      } else {
        b.addEventListener('mouseenter', () => { if (!U.ctxPinned) closeContextSubs(); });
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          if (b.disabled) return;
          closeContext();
          if (it.action) Promise.resolve(it.action(e)).catch((err) => toast(err.message || String(err), 'error'));
        });
      }
      el.appendChild(b);
    }
  }
  function showContext(x, y, items) {
    const el = $('#contextMenu');
    if (!el) return;
    closeContext();
    fillContext(el, items, x, y);
    el.classList.add('open');
    const w = el.offsetWidth, h = el.offsetHeight;
    let left = Math.min(Math.max(6, x), Math.max(6, innerWidth - w - 6));
    let top = Math.min(Math.max(6, y), Math.max(6, innerHeight - h - 6));
    el.style.left = left + 'px'; el.style.top = top + 'px';
    U.ctx = { x, y };
  }
  function openContextFromEvent(ev, items) { showContext(ev.clientX, ev.clientY, items); }
  function e_ctx(ev, items, anchor) {
    if (ev && typeof ev.clientX === 'number' && (ev.clientX || ev.clientY || ev.type === 'contextmenu')) {
      showContext(ev.clientX, ev.clientY, items);
    } else if (anchor) {
      openContextAt(anchor, items);
    } else {
      showContext(120, 120, items);
    }
  }
  function openContextAt(anchor, items) {
    const r = anchor.getBoundingClientRect();
    showContext(r.left, r.bottom + 2, items);
  }

  function archiveSubmenu(paths) {
    const formats = U.archiveFormats || [
      { id: 'zip', label: 'ZIP', available: true }, { id: '7z', label: '7-Zip', available: true },
      { id: 'tar.gz', label: 'TAR.GZ', available: true }, { id: 'tar.xz', label: 'TAR.XZ', available: true }, { id: 'rar', label: 'RAR', available: false },
    ];
    return formats.map((f) => ({
      label: f.label + ' (.' + f.id + ')' + (f.available ? '' : ' — ferramenta ausente'), icon: 'archive', disabled: !f.available,
      action: () => openArchiveDialog(paths, f.id),
    }));
  }
  function ensureArchiveFormats() {
    if (U.archiveFormats) return Promise.resolve(U.archiveFormats);
    return rpc('archive.formats').then((r) => { U.archiveFormats = r.formats || []; return U.archiveFormats; }).catch(() => U.archiveFormats || []);
  }
  async function ensureProbeForMenu(entry) {
    if (!entry || entry.isDir || !['image', 'video', 'audio'].includes(entry.category)) return;
    if (U.probeCache.has(entry.path)) return;
    try { const info = await rpc('preview.probe', { path: entry.path }); const m = Object.assign({}, info, { size: entry.size }); U.probeCache.set(entry.path, m); } catch (_) {}
  }

  function availableTypeFilters() {
    const set = new Set(['deb', 'sh', 'jpeg', 'jpg', 'png', 'gif', 'webp', 'svg', 'mp4', 'mkv', 'webm', 'mp3', 'pdf', 'md', 'txt', 'json', 'js', 'zip']);
    const entries = [...(U.listing.entries || []), ...(U.catEntries || []), ...(U.search.results || [])];
    for (const e of entries) {
      if (e && !e.isDir) {
        const ex = (e.ext || extOf(e.name) || '').toLowerCase();
        if (ex) set.add(ex);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }
  function typeFilterSubmenu() {
    const items = availableTypeFilters().map((ex) => ({
      label: '.' + ex,
      icon: FILE_ICON_BY_EXT[ex] || 'file',
      checked: U.fileTypeFilter === ex,
      action: () => setFileTypeFilter(U.fileTypeFilter === ex ? '' : ex),
    }));
    if (U.fileTypeFilter) items.unshift({ label: 'Mostrar todos os tipos', icon: 'close', action: clearFileTypeFilter }, { separator: true });
    return items;
  }

  function fileContextItems(entry) {
    const sel = selectedEntries();
    const many = sel.length > 1;
    const paths = U.selection.has(entry.path) ? sel.map((e) => e.path) : [entry.path];
    const isMedia = entry.category === 'image' || entry.category === 'video';
    const items = [
      { header: many ? paths.length + ' itens selecionados' : entry.name },
      ...(many ? [] : [{ label: entry.isDir ? 'Abrir pasta' : entry.category === 'app' ? 'Instalar aplicativo…' : 'Abrir', icon: entry.isDir ? 'folder-open' : entry.category === 'app' ? 'download' : 'open', action: () => primaryAction(entry) }]),
      ...(paths.length && !(paths.length === 1 && entry.isDir) ? [{ label: 'Abrir com...', icon: 'open', action: () => openWithDialog(paths) }] : []),
      ...(!many && isMedia ? [{ label: 'Aplicar wallpaper', icon: 'image', action: () => { applyWallpaper(entry.path, entry.category === 'video' ? 'video' : 'image').catch((err) => toast(err.message || String(err), 'error')); } }] : []),
      ...(!many && entry.category === 'audio' ? [{ label: 'Reproduzir na prévia', icon: 'play', action: () => { setPreview(entry); previewPlay(); } }] : []),
      ...(!many && entry.category === 'video' ? [{ label: 'Extrair áudio (MP3)…', icon: 'audio', action: () => openConvertDialog('audio', entry.path) }, { label: 'Converter vídeo…', icon: 'convert', action: () => openConvertDialog('video', entry.path) }] : []),
      ...(!many && entry.category === 'audio' ? [{ label: 'Converter áudio…', icon: 'convert', action: () => openConvertDialog('audio', entry.path) }] : []),
      ...(!many && entry.category === 'app' ? [{ label: 'Instalar aplicativo…', icon: 'download', action: () => installApp(entry) }] : []),
      ...(paths.some((p) => isArchive({ name: baseName(p), ext: extOf(baseName(p)) })) ? [{ label: 'Extrair', icon: 'extract', children: () => {
        const archives = (sel.length ? sel : [entry]).filter((e) => isArchive(e));
        const first = archives[0] || entry;
        return [
          { label: 'Extrair aqui', icon: 'extract', action: () => extractArchive(first.path, 'here') },
          { label: 'Extrair para pasta com o nome…', icon: 'folder', action: () => extractArchive(first.path, 'folder') },
          { label: 'Extrair para…', icon: 'folder-open', action: () => openExtractDialog(first) },
        ];
      } }] : []),
      { separator: true },
      { label: 'Copiar', icon: 'copy', keys: shortcutKeys('copy', 'Ctrl+C'), action: () => clipboardAction('copy') },
      { label: 'Recortar', icon: 'cut', keys: shortcutKeys('cut', 'Ctrl+X'), action: () => clipboardAction('cut') },
      { label: 'Colar nesta pasta', icon: 'paste', keys: shortcutKeys('paste', 'Ctrl+V'), disabled: !(U.clipboard && entry.isDir), action: () => pasteInto(entry.path) },
      { label: 'Duplicar', icon: 'duplicate', keys: shortcutKeys('duplicate', 'Ctrl+D'), action: duplicateSelection },
      ...(many ? [] : [{ label: 'Renomear…', icon: 'rename', keys: 'F2', action: () => renameEntryDialog(entry) }]),
      { separator: true },
      { label: 'Compartilhar', icon: 'share', children: () => [
        { label: 'Enviar por e-mail', icon: 'mail', action: () => shareFiles(paths, 'email') },
        { label: 'Enviar por Bluetooth', icon: 'bluetooth', action: () => shareFiles(paths, 'bluetooth') },
        { label: 'Copiar caminhos', icon: 'copy', action: () => copyText(paths.join('\n')) },
        { label: 'Copiar como link file://', icon: 'link', action: () => copyText(paths.map((p) => 'file://' + encodeURI(p)).join('\n')) },
      ] },
      { label: 'Compactar', icon: 'archive', children: () => archiveSubmenu(paths) },
      ...(U.clipboard && U.clipboard.paths.length ? [{ label: 'Colar', icon: 'paste', keys: 'Ctrl+V', disabled: !entry.isDir, action: () => pasteInto(entry.path) }] : []),
      { separator: true },
      { label: 'Mover para a lixeira', icon: 'trash', keys: shortcutKeys('trash', 'Delete'), action: trashSelection },
      { label: 'Excluir permanentemente', icon: 'delete', keys: shortcutKeys('delete-permanent', 'Shift+Delete'), danger: true, action: deletePermanentSelection },
      { separator: true },
      { label: 'Propriedades', icon: 'info', action: () => loadProperties(entry.path) },
      { label: 'Copiar caminho', icon: 'copy', action: () => copyText(entry.path) },
      { label: 'Abrir no terminal', icon: 'terminal', action: () => rpc('file.openTerminal', { path: entry.isDir ? entry.path : parentOf(entry.path) }).catch((err) => toast(err.message, 'error')) },
      { label: 'Abrir pasta contenedora', icon: 'folder-open', disabled: entry.isDir, action: () => openExternal(parentOf(entry.path)) },
      { label: 'Filtrar por tipo de arquivo', icon: 'filter', children: () => typeFilterSubmenu() },
      { separator: true },
      { label: 'Personalizar ícone/rótulo…', icon: 'edit', action: () => openCustomizeDialog({ key: (entry.isDir ? 'folder.' : 'file.') + entry.path, label: baseName(entry.path), icon: categoryIcon(entry), kind: entry.isDir ? 'folder' : 'file' }) },
    ];
    ensureArchiveFormats(); ensureProbeForMenu(entry);
    return items;
  }

  function backgroundContextItems(ev) {
    const inFiles = U.view === 'files';
    const canPaste = !!U.clipboard && inFiles;
    const st = U.settings || {};
    const sortBy = st.sortBy || 'name';
    return [
      ...(U.view === 'category' || U.view === 'apps' ? [
        { label: 'Mostrar por pastas', icon: 'folder', checked: !!categoryGrouped(), action: toggleCategoryGrouped },
        { separator: true },
      ] : []),
      { header: U.view === 'category' ? ('Pastas adicionadas — ' + (CATS.find((c) => c.id === U.tab)?.label || '')) : ('Área de trabalho — ' + (U.dir || '')) },
      { label: 'Nova pasta…', icon: 'plus', keys: 'Ctrl+Shift+N', disabled: !inFiles, action: newFolderDialog },
      { label: 'Adicionar pasta aos acessos', icon: 'folder', action: () => addToSlideshowFolders(U.dir) },
      { label: 'Colar', icon: 'paste', keys: 'Ctrl+V', disabled: !canPaste, action: () => pasteInto(U.dir) },
      { label: 'Atualizar', icon: 'refresh', keys: 'F5', action: () => reloadCurrent(true) },
      { label: 'Abrir pasta no gerenciador do sistema', icon: 'open', action: () => openExternal(U.dir) },
      { label: 'Abrir no terminal', icon: 'terminal', action: () => rpc('file.openTerminal', { path: U.dir }).catch((err) => toast(err.message, 'error')) },
      { label: 'Filtrar por tipo de arquivo', icon: 'filter', children: () => typeFilterSubmenu() },
      { label: 'Propriedades da pasta', icon: 'info', action: () => loadProperties(U.dir) },
      { separator: true },
      { label: 'Ordenar por', icon: 'sort', children: () => [
        ['name', 'Nome', 'text'], ['type', 'Tipo', 'filter'], ['date', 'Data', 'clock'], ['resolution', 'Resolução', 'monitor'], ['size', 'Tamanho', 'hash'],
      ].map(([id, l, i]) => ({ label: l, icon: i, checked: sortBy === id, action: () => patchSettings({ sortBy: id }).then(() => reloadCurrent(true)) })) },
      { label: 'Exibir', icon: 'eye', children: () => [
        ...(U.view === 'category' || U.view === 'apps' ? [
          { label: 'Mostrar por pastas', icon: 'folder', checked: !!categoryGrouped(), action: toggleCategoryGrouped },
          { separator: true },
        ] : []),
        { label: 'Miniaturas dos arquivos', icon: 'image', checked: !!st.showThumbnails, action: () => patchSettings({ showThumbnails: !st.showThumbnails }) },
        { label: 'Nomes dos arquivos', icon: 'text', checked: !!st.showNames, action: () => patchSettings({ showNames: !st.showNames }) },
        { label: 'Miniaturas + nomes', icon: 'both', action: () => patchSettings({ showThumbnails: true, showNames: true }) },
        { label: 'Mostrar extensões de arquivos', icon: 'hash', checked: !!st.showExtensions, action: () => patchSettings({ showExtensions: !st.showExtensions }) },
        { label: 'Extensões', icon: 'filter', action: () => openExtensionsDialog() },
        { label: 'Detalhes dos arquivos', icon: 'list', checked: !!st.showDetails, action: toggleDetailsSection },
        { label: 'Diretório do arquivo', icon: 'folder-open', checked: !!st.showDirectory, action: () => patchSettings({ showDirectory: !st.showDirectory }) },
        { separator: true },
        { label: st.viewMode === 'list' ? 'Exibir como grade' : 'Exibir como lista', icon: st.viewMode === 'list' ? 'grid' : 'list', action: () => patchSettings({ viewMode: st.viewMode === 'list' ? 'grid' : 'list' }) },
          { label: 'Mostrar arquivos ocultos', icon: 'eye', checked: U.showHidden, action: () => { U.showHidden = !U.showHidden; reloadCurrent(true); } },
      ] },
      { separator: true },
      { label: 'Próximo wallpaper (exibição automática)', icon: 'arrow-right', action: () => slideshowNext(true) },
      { label: U.slideshow.on ? 'Parar exibição automática' : 'Iniciar exibição automática', icon: U.slideshow.on ? 'stop' : 'play', action: () => U.slideshow.on ? stopSlideshow() : startSlideshow() },
      { label: U.slideshow.on ? 'Escolher próxima imagem/vídeo manualmente' : 'Aleatório agora (uma troca)', icon: 'refresh', action: slideshowRandomOnce },
      { label: 'Parar vídeo ao vivo do wallpaper', icon: 'stop', action: () => rpc('wallpaper.stop').then((r) => { toast(r.message || 'Vídeo encerrado', 'ok'); U.slideshow.current = null; renderContent(); }).catch((e) => toast(e.message, 'error')) },
      { separator: true },
      { label: 'Abrir seleção como wallpaper', icon: 'image', disabled: !(U.preview.path && ['image', 'video'].includes(U.preview.kind)), action: () => applyWallpaper(U.preview.path, U.preview.kind) },
      { label: 'Personalizar ícone/rótulo desta pasta…', icon: 'edit', action: () => openCustomizeDialog({ key: 'folder.' + U.dir, label: baseName(U.dir), icon: 'folder', kind: 'folder' }) },
    ];
  }
  async function slideshowRandomOnce() {
    const items = await buildSlideshowPlaylist();
    if (!items.length) { toast('Nenhuma mídia nas pastas adicionadas', 'info'); return; }
    const item = items[Math.floor(Math.random() * items.length)];
    try { await applyWallpaper(item.path, item.category === 'video' ? 'video' : 'image'); toast('Wallpaper: ' + item.name, 'ok'); } catch (e) { toast(e.message, 'error'); }
  }
  async function toggleDetailsSection() {
    const next = !U.settings.showDetails;
    U.rightSections.details = !next;
    await patchSettings({ showDetails: next });
    if (!U.settings.showRight) await patchSettings({ showRight: true });
    renderRight();
  }

  // ------------------------------------------------------------------ PROGRESSO DE CÓPIA/MOVER
  function hideTransferOverlay() {
    const wrap = $('#transferProgress');
    if (!wrap) return;
    wrap.hidden = true;
    wrap.classList.remove('done', 'error');
    U.transfer.jobId = null;
  }
  function renderTransferJob(job, fallbackLabel) {
    const wrap = $('#transferProgress');
    if (!wrap || !job) return;
    const done = job.status === 'done';
    const err = job.status === 'error';
    let pct = done ? 100 : Math.round(Math.max(0, Math.min(1, Number(job.progress) || 0)) * 100);
    if (!done && !err) pct = Math.min(99, pct);
    wrap.hidden = false;
    wrap.classList.toggle('done', done);
    wrap.classList.toggle('error', err);
    const labelEl = $('#transferLabel'), pctEl = $('#transferPct'), fillEl = $('#transferFill'), msgEl = $('#transferMsg');
    if (labelEl) labelEl.textContent = job.kind === 'move' ? (job.label || 'Movendo arquivos') : (job.label || 'Copiando arquivos');
    if (pctEl) pctEl.textContent = pct + '%';
    if (fillEl) fillEl.style.width = Math.max(pct, (!done && !err) ? 2 : 0) + '%';
    if (msgEl) msgEl.textContent = job.message || fallbackLabel || '';
  }
  function watchTransfer(jobId, fallbackLabel) {
    if (U.transfer.hideTimer) { clearTimeout(U.transfer.hideTimer); U.transfer.hideTimer = null; }
    U.transfer.jobId = jobId;
    return new Promise((resolve) => {
      const tick = async () => {
        let job = null;
        try {
          const r = await rpc('jobs.list');
          U.jobs = r.jobs || [];
          job = U.jobs.find((j) => j.id === jobId) || null;
        } catch (_) {}
        if (!job) {
          if (U.transfer.jobId === jobId) hideTransferOverlay();
          resolve(null);
          return;
        }
        if (U.transfer.jobId === jobId) renderTransferJob(job, fallbackLabel);
        renderRightJobs();
        renderStatus();
        if (U.jobsOpen) updateJobsModal();
        if (U.view === 'jobs') renderJobsInContent();
        if (job.status === 'running') {
          setTimeout(tick, 180);
          return;
        }
        loadJobs().catch(() => {});
        if (U.transfer.jobId === jobId) {
          U.transfer.hideTimer = setTimeout(() => { hideTransferOverlay(); }, 1400);
        }
        resolve(job);
      };
      tick();
    });
  }
  async function startTransfer(paths, destDir, cut) {
    const r = await rpc('file.transferStart', { paths, destDir, cut: !!cut });
    if (r && r.jobId) {
      const job = await watchTransfer(r.jobId, r.label);
      return { job, res: r };
    }
    throw new Error('O motor não iniciou a transferência');
  }

  // ------------------------------------------------------------------ OPERAÇÕES DE ARQUIVO
  function clipboardAction(mode) {
    const entries = selectedEntries();
    if (!entries.length) { toast('Selecione ao menos um arquivo', 'info'); return; }
    U.clipboard = { mode, paths: entries.map((e) => e.path) };
    toast(entries.length + ' item(ns) ' + (mode === 'cut' ? 'recortado(s)' : 'copiado(s)') + ' — use Ctrl+V para colar', 'ok');
    updateTabsActions();
    renderContent();
  }
  async function pasteInto(destDir) {
    if (!U.clipboard || !U.clipboard.paths.length) { toast('Nada para colar', 'info'); return; }
    const { mode, paths } = U.clipboard;
    const cut = mode === 'cut';
    try {
      const { job, res } = await startTransfer(paths, destDir, cut);
      if (job && job.status === 'error') {
        toast(job.message || 'Falha ao colar', 'error');
      } else {
        toast((job && job.message) || res.label || 'Itens colados', 'ok');
        if (cut) U.clipboard = null;
      }
      updateTabsActions();
      await loadLeftData(); await reloadCurrent(true);
    } catch (e) { toast(e.message, 'error'); }
  }
  function pasteAction() {
    if (U.view === 'files') return pasteInto(U.dir);
    openModal({
      title: 'Colar em…', icon: 'paste', size: 'narrow',
      bodyHtml: '<div class="field"><span>Pasta de destino</span><input id="pasteDest" class="input" value="' + esc(U.dir || U.home) + '"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="pasteGo">' + ic('paste') + '<span>Colar</span></button>',
    });
    $('#pasteGo').onclick = async () => {
      const dest = $('#pasteDest').value.trim(); if (!dest) return;
      try { await rpc('dir.list', { path: dest }); } catch (e) { toast('Destino inválido: ' + e.message, 'error'); return; }
      closeModal();
      try { await pasteInto(dest); } catch (e) { toast(e.message, 'error'); }
    };
  }
  async function duplicateSelection() {
    const entries = selectedEntries();
    if (!entries.length) { toast('Selecione ao menos um arquivo', 'info'); return; }
    let ok = 0; const errs = [];
    for (const e of entries) { try { await rpc('file.duplicate', { path: e.path }); ok++; } catch (err) { errs.push(e.name + ': ' + err.message); } }
    toast(ok + ' cópia(s) criada(s)' + (errs.length ? ' · ' + errs.length + ' falha(s)' : ''), errs.length ? 'info' : 'ok');
    await reloadCurrent(true);
  }
  async function trashSelection() {
    const entries = selectedEntries();
    if (!entries.length) { toast('Selecione ao menos um arquivo', 'info'); return; }
    if (U.view === 'trash') { toast('Use "Excluir permanentemente" na lixeira', 'info'); return; }
    const paths = entries.map((e) => e.path);
    try {
      const r = await rpc('file.trash', { paths });
      toast(r.message || 'Enviado(s) para a lixeira', 'ok');
      U.selection.clear();
      if (U.preview.path && paths.includes(U.preview.path)) setPreview(null);
      await loadLeftData(); await reloadCurrent(true);
    } catch (e) { toast(e.message, 'error'); }
  }
  function deletePermanentSelection() {
    const entries = selectedEntries();
    if (!entries.length) { toast('Selecione ao menos um arquivo', 'info'); return; }
    const paths = entries.map((e) => e.path);
    confirmDialog('Excluir permanentemente', 'Excluir <strong>' + (paths.length === 1 ? esc(baseName(paths[0])) : paths.length + ' itens') + '</strong> permanentemente? Esta ação não pode ser desfeita.', 'Excluir', async () => {
      const r = await rpc('file.deletePermanent', { paths });
      toast(r.message || 'Excluído(s)', 'ok');
      U.selection.clear();
      if (U.preview.path && paths.includes(U.preview.path)) setPreview(null);
      await loadLeftData(); await reloadCurrent(true);
    }, true);
  }
  async function shareFiles(paths, target) {
    try {
      const r = await rpc('file.share', { paths, target });
      toast(r.message || 'Compartilhamento iniciado', r.ok === false ? 'info' : 'ok');
    } catch (e) { toast(e.message, 'error'); }
  }

  // ------------------------------------------------------------------ DIÁLOGOS DE ARQUIVO
  function newFolderDialog() {
    const base = U.view === 'files' ? U.dir : (U.dir || U.home);
    openModal({
      title: 'Nova pasta', icon: 'folder', size: 'narrow',
      bodyHtml: '<div class="field"><span>Local</span><div class="hint">' + esc(base) + '</div></div><div class="field"><span>Nome da pasta</span><input id="nfName" class="input" placeholder="Minha pasta" maxlength="200"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="nfOk">' + ic('check') + '<span>Criar</span></button>',
    });
    const go = async () => {
      const name = $('#nfName').value.trim(); if (!name) { toast('Informe um nome', 'info'); return; }
      try { const r = await rpc('dir.mkdir', { path: base, name }); toast(r.message || 'Pasta criada', 'ok'); closeModal(); if (U.view === 'files') await loadDir(U.dir, true); else await reloadCurrent(true); }
      catch (e) { toast(e.message, 'error'); }
    };
    $('#nfOk').onclick = go;
    $('#nfName').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }
  function addFolderDialog() {
    openModal({
      title: 'Adicionar pasta aos acessos', icon: 'folder', size: 'narrow',
      bodyHtml: '<div class="field"><span>Caminho da pasta</span><input id="afPath" class="input" value="' + esc(U.dir || U.home) + '" placeholder="/home/usuário/Imagens"></div>' +
        '<div class="hint">A pasta é fixada no painel esquerdo, usada pela exibição automática (Exibição) e incluída automaticamente nas abas Imagens, Vídeos, Documentos e Apps.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="afOk">' + ic('plus') + '<span>Adicionar</span></button>',
    });
    const go = async () => {
      const path = $('#afPath').value.trim(); if (!path) return;
      try {
        const r = await rpc('dir.list', { path });
        const folders = (U.settings.folders || []).slice();
        if (!folders.includes(r.path)) folders.push(r.path);
        await patchSettings({ folders }); await loadLeftData();
        if (U.view === 'category' || U.view === 'apps') await reloadCurrent(true);
        toast('Pasta adicionada: ' + r.path, 'ok'); closeModal();
      } catch (e) { toast('Pasta inválida: ' + e.message, 'error'); }
    };
    $('#afOk').onclick = go;
    $('#afPath').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }
  function renameEntryDialog(entry) {
    openModal({
      title: 'Renomear', icon: 'rename', size: 'narrow',
      bodyHtml: '<div class="field"><span>Novo nome</span><input id="rnName" class="input" value="' + esc(entry.name) + '" maxlength="255"></div><div class="hint">' + esc(entry.path) + '</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="rnOk">' + ic('check') + '<span>Renomear</span></button>',
    });
    $('#rnName').select();
    const go = async () => {
      const name = $('#rnName').value.trim(); if (!name || name === entry.name) { closeModal(); return; }
      try { const r = await rpc('file.rename', { path: entry.path, name }); toast(r.message || 'Renomeado', 'ok'); closeModal(); if (U.preview.path === entry.path) U.preview.path = r.path; await reloadCurrent(true); }
      catch (e) { toast(e.message, 'error'); }
    };
    $('#rnOk').onclick = go;
    $('#rnName').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }
  function renameSelection() { const entries = selectedEntries(); if (entries.length !== 1) { toast('Selecione exatamente 1 item para renomear', 'info'); return; } renameEntryDialog(entries[0]); }

  async function loadProperties(path) {
    try { const p = await rpc('file.properties', { path }); showPropertiesModal(p); } catch (e) { toast(e.message, 'error'); }
  }
  function showPropertiesModal(p) {
    const m = p.media || null;
    const rows = [
      ['Nome', p.name], ['Caminho', p.path], ['Tipo', CAT_LABEL[p.category] || p.category], ['MIME', p.mime],
      ['Tamanho', p.sizeHuman + (p.isDir ? '' : ' (' + Number(p.size).toLocaleString('pt-BR') + ' bytes)')],
      ['Modificado', fmtDate(p.modified)], ['Permissões', p.mode ? p.mode + (p.readonly ? ' (somente leitura)' : '') : (p.readonly ? 'somente leitura' : 'leitura/escrita')],
      ['Dono / Grupo', (p.owner || p.uid || '—') + ' / ' + (p.group || p.gid || '—')], ['Inode', p.inode], ['Links', p.links],
      ['Link simbólico', p.symlink ? 'Sim' : 'Não'],
    ];
    if (p.isDir) rows.push(['Itens na pasta', p.children]);
    if (m) {
      if (m.width && m.height) rows.push(['Resolução', m.width + ' × ' + m.height]);
      if (m.duration) rows.push(['Duração', fmtTime(m.duration)]);
      if (m.fps) rows.push(['FPS', Number(m.fps).toFixed(2)]);
      if (m.codec) rows.push(['Codec de vídeo', m.codec + (m.pixFmt ? ' (' + m.pixFmt + ')' : '')]);
      if (m.audioCodec) rows.push(['Codec de áudio', m.audioCodec + (m.sampleRate ? ' · ' + m.sampleRate + ' Hz' : '') + (m.channels ? ' · ' + m.channels + ' canais' : '')]);
      if (m.bitrate) rows.push(['Bitrate', fmtBitrate(m.bitrate)]);
    }
    openModal({
      title: 'Propriedades', icon: 'info', size: 'narrow',
      bodyHtml: '<div class="kv">' + rows.map(([k, v]) => '<span class="k">' + esc(k) + '</span><span class="v">' + esc(v == null ? '—' : v) + '</span>').join('') + '</div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="ppCopy">' + ic('copy') + '<span>Copiar caminho</span></button>' + (p.isDir ? '' : '<button type="button" class="btn ghost-btn" id="ppLocation">' + ic('folder-open') + '<span>Abrir local</span></button>') + '<button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
    });
    $('#ppCopy').onclick = () => copyText(p.path);
    const loc = $('#ppLocation'); if (loc) loc.onclick = () => { closeModal(); navigateTo(parentOf(p.path)); };
  }

  // ------------------------------------------------------------------ ARQUIVOS COMPACTADOS
  async function openArchiveDialog(paths, format) {
    const entry0 = entryByPath(paths[0]);
    const base = paths.length === 1 ? baseName(paths[0]) : baseName(parentOf(paths[0]));
    const destDefault = entry0 ? parentOf(paths[0]) : (U.dir || U.home);
    const formats = await ensureArchiveFormats();
    const sel = format || 'zip';
    openModal({
      title: 'Compactar arquivos', icon: 'archive', size: 'narrow',
      bodyHtml: '<div class="field"><span>Itens</span><div class="hint">' + paths.map((p) => esc(baseName(p))).join(', ') + '</div></div>' +
        '<div class="field"><span>Formato</span><select id="acFormat" class="input">' + formats.map((f) => '<option value="' + esc(f.id) + '"' + (f.id === sel ? ' selected' : '') + (f.available ? '' : ' disabled') + '>' + esc(f.label) + ' (.' + esc(f.id) + ')' + (f.available ? '' : ' — ferramenta ausente') + '</option>').join('') + '</select></div>' +
        '<div class="field"><span>Nome do arquivo (sem extensão)</span><input id="acName" class="input" value="' + esc(base) + '"></div>' +
        '<div class="field"><span>Salvar em</span><input id="acDest" class="input" value="' + esc(destDefault) + '"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="acOk">' + ic('archive') + '<span>Compactar</span></button>',
    });
    $('#acOk').onclick = async () => {
      const fmt = $('#acFormat').value, name = $('#acName').value.trim(), destDir = $('#acDest').value.trim();
      if (!destDir) { toast('Informe a pasta de destino', 'info'); return; }
      const btn = $('#acOk'); btn.disabled = true;
      try { const r = await rpc('archive.create', { paths, destDir, name, format: fmt }); toast(r.message || 'Arquivo criado', 'ok'); closeModal(); await loadLeftData(); await reloadCurrent(true); }
      catch (e) { toast(e.message, 'error'); } finally { btn.disabled = false; }
    };
  }
  async function extractArchive(archive, mode, destDir) {
    try {
      const r = await rpc('archive.extract', { archive, mode, destDir: destDir || '' });
      toast(r.message || 'Extraído', 'ok');
      await loadLeftData(); await reloadCurrent(true);
    } catch (e) { toast(e.message, 'error'); }
  }
  function openExtractDialog(entry) {
    const folder = (U.dir || parentOf(entry.path)) + '/' + entry.name.replace(/\.(tar\.(gz|xz|bz2)|[a-z0-9]+)$/i, '');
    openModal({
      title: 'Extrair arquivo compactado', icon: 'extract', size: 'narrow',
      bodyHtml: '<div class="field"><span>Arquivo</span><div class="hint">' + esc(entry.path) + '</div></div>' +
        '<div class="field"><span>Destino</span>' +
        '<label class="monitor-opt"><input type="radio" name="exMode" value="here"> Extrair aqui (na mesma pasta)</label>' +
        '<label class="monitor-opt"><input type="radio" name="exMode" value="folder" checked> Extrair para uma pasta com o nome do arquivo</label>' +
        '<label class="monitor-opt"><input type="radio" name="exMode" value="to"> Extrair para a pasta escolhida abaixo</label></div>' +
        '<div class="field"><span>Pasta de destino (opção 3)</span><input id="exDest" class="input" value="' + esc(folder) + '"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="exOk">' + ic('extract') + '<span>Extrair</span></button>',
    });
    $('#exOk').onclick = async () => {
      const mode = (document.querySelector('input[name="exMode"]:checked') || {}).value || 'folder';
      const dest = mode === 'to' ? $('#exDest').value.trim() : '';
      if (mode === 'to' && !dest) { toast('Informe a pasta de destino', 'info'); return; }
      closeModal(); await extractArchive(entry.path, mode, dest);
    };
  }

  // ------------------------------------------------------------------ REDE LOCAL (P2P)
  async function loadNetwork(force) {
    try {
      const [st, pr] = await Promise.all([rpc('network.status'), rpc('network.peers')]);
      const peers = (pr && pr.peers) || [];
      const sig = JSON.stringify([st, peers]);
      const changed = sig !== U.netSig;
      U.netStatus = st; U.peers = peers; U.netSig = sig;
      if (U.netSelectedPeer) {
        const fresh = peers.find((p) => p.id === U.netSelectedPeer.id);
        if (fresh) U.netSelectedPeer = fresh;
      }
      if (changed || force) {
        renderLeft(); renderStatus();
        if (U.view === 'network') {
          renderNetwork();
          if (U.netSelectedPeer && U.netSelectedPeer.paired && (force || !U.netBrowse) && !U.netBrowseBusy) {
            U.netBrowseBusy = true;
            browsePeer(U.netSelectedPeer, U.netPath || '').finally(() => { U.netBrowseBusy = false; });
          }
        }
      }
    } catch (e) { /* mantém dados anteriores */ }
  }
  function openPeerView(peer) {
    if (U.view === 'network' && !U.netSelectedPeer && U.dir) U.stack.push({ view: 'files', dir: U.dir, tab: U.tab });
    U.view = 'network'; U.netSelectedPeer = peer; U.netBrowse = null; U.netPath = '';
    renderTabs(); renderBreadcrumb();
    if (peer.paired) { browsePeer(peer, ''); } else { renderNetwork(); }
  }
  async function browsePeer(peer, path) {
    if (!peer) return;
    if (!peer.paired) { renderNetwork(); return; }
    try {
      const listing = await rpc('network.browse', { host: peer.host, port: peer.port, id: peer.id, path: path || '' });
      U.netBrowse = listing;
      U.netPath = listing.path || '';
      U.netBrowseError = '';
    } catch (e) {
      U.netBrowse = null; U.netBrowseError = e.message || String(e);
      if ((e.message || '').toLowerCase().includes('senha')) { toast('Senha necessária ou incorreta. Use "Parear / trocar senha".', 'error'); }
      else toast(e.message || String(e), 'error');
    }
    renderNetwork();
  }
  function peerPort(p) { return p.port || (U.netStatus && U.netStatus.port) || 0; }

  function renderNetwork() {
    const grid = $('#grid'), rows = $('#rows'), empty = $('#empty');
    grid.hidden = true; grid.innerHTML = '';
    rows.hidden = false; empty.hidden = true;
    const st = U.netStatus;
    const selfId = st ? st.id : '';
    let html = '';
    if (st) {
      html += '<div class="row-card" style="align-items:flex-start;flex-wrap:wrap"><div class="row-icon">' + ic('server') + '</div><div class="row-main" style="min-width:14rem"><div class="row-title">Este dispositivo · ' + esc(st.name) + ' <span class="tag ok">você</span></div>' +
        '<div class="row-sub">ID ' + esc(String(st.id || '').slice(0, 12)) + '… · porta ' + st.port + ' · ' + (st.passwordRequired ? 'exige senha' : 'sem senha (somente leitura)') + ' · ' + (st.allowWrite ? 'pares podem escrever' : 'somente leitura') + '</div>' +
        '<div class="row-sub">IPs: ' + esc((st.ips || []).join(', ') || 'sem rede') + ' · descoberta UDP ' + st.discoveryPort + (st.discover ? ' ativa' : ' desligada') + ' · pasta compartilhada: ' + esc(st.root) + '</div></div>' +
        '<div class="row-actions" style="flex-wrap:wrap"><button type="button" class="btn small accent-btn" id="netConfigBtn">' + ic('settings') + '<span class="ui-text">Configurar dispositivo</span></button>' +
        '<button type="button" class="btn small" id="netAddPeerBtn">' + ic('plus') + '<span class="ui-text">Adicionar par por IP</span></button>' +
        '<button type="button" class="btn small ghost-btn" id="netRefreshBtn" title="Atualizar agora">' + ic('refresh') + '</button></div></div>';
    } else {
      html += '<div class="side-empty">Obtendo estado da rede local…</div>';
    }
    html += '<div class="hint" style="padding:.15rem .2rem">' + ic('peers') + ' Cada instância do Wallpcore é ao mesmo tempo par e anfitriã: descobre outras na rede local (UDP ' + ((U.netStatus && U.netStatus.discoveryPort) || 47820) + '), pareia por senha opcional e compartilha arquivos. Nunca conecta ao próprio dispositivo.</div>';

    // Pares
    html += '<div class="row-card" style="background:transparent;border-style:dashed"><div class="row-icon">' + ic('network') + '</div><div class="row-main"><div class="row-title">Dispositivos próximos e pares (' + U.peers.length + ')</div><div class="row-sub">Descoberta automática a cada poucos segundos. Pares manuais por IP também aparecem aqui.</div></div></div>';
    if (!U.peers.length) {
      html += '<div class="side-empty">Nenhum par encontrado ainda. Abra o Wallpcore em outro computador/celular na mesma rede (ou conecte por USB/rede e use "Adicionar par por IP").</div>';
    }
    for (const p of U.peers) {
      const active = U.netSelectedPeer && U.netSelectedPeer.id === p.id;
      html += '<div class="row-card' + (active ? ' selected' : '') + '" data-peer="' + esc(p.id) + '" onclick="void 0">' +
        '<div class="row-icon">' + ic(p.sameDevice ? 'phone' : 'peers') + '</div>' +
        '<div class="row-main"><div class="row-title">' + esc(p.name) + (p.paired ? ' <span class="tag ok">pareado</span>' : ' <span class="tag">não pareado</span>') + (p.passwordRequired ? ' <span class="tag accent">' + ic('lock') + ' com senha</span>' : '') + (p.allowWrite ? ' <span class="tag">escrita liberada</span>' : '') + '</div>' +
        '<div class="row-sub">' + esc(p.host) + ':' + peerPort(p) + (p.version ? ' · v' + esc(p.version) : '') + (p.sameDevice ? ' · celular/tablet (USB ou rede)' : '') + ' · visto ' + esc(relTime(p.lastSeen)) + '</div></div>' +
        '<div class="row-actions">' +
        (p.paired
          ? '<button type="button" class="btn small accent-btn" data-peer-open="' + esc(p.id) + '">' + ic('folder-open') + '<span class="ui-text">Abrir arquivos</span></button>' +
            '<button type="button" class="btn small" data-peer-sync="' + esc(p.id) + '" title="Baixar/sincronizar uma pasta do par">' + ic('sync') + '<span class="ui-text">Sincronizar</span></button>'
          : '<button type="button" class="btn small accent-btn" data-peer-pair="' + esc(p.id) + '">' + ic('key') + '<span class="ui-text">Parear</span></button>') +
        '<button type="button" class="btn small ghost-btn" data-peer-more="' + esc(p.id) + '" title="Opções do par">' + ic('more') + '</button></div></div>';
    }

    // Navegação no par selecionado
    if (U.netSelectedPeer) {
      const p = U.netSelectedPeer;
      html += '<div class="row-card" style="flex-direction:column;align-items:stretch;gap:.45rem;border-color:var(--accent)"><div style="display:flex;align-items:center;gap:.5rem;flex-wrap:wrap"><div class="row-icon">' + ic('folder-open') + '</div><div class="row-main"><div class="row-title">Arquivos de ' + esc(p.name) + ' <span class="hint">' + esc(p.host) + ':' + peerPort(p) + '</span></div><div class="row-sub">' + (U.netBrowse ? 'Pasta remota: ' + esc(U.netBrowse.path) : (U.netBrowseError ? 'Erro: ' + esc(U.netBrowseError) : 'Carregando…')) + '</div></div>' +
        '<div class="row-actions" style="flex-wrap:wrap">' +
        (U.netBrowse && U.netBrowse.parent ? '<button type="button" class="btn small" id="netUpBtn">' + ic('chevron-up') + '<span class="ui-text">Acima</span></button>' : '') +
        '<button type="button" class="btn small accent-btn" id="netUploadBtn" title="Enviar os arquivos selecionados na pasta local">' + ic('send') + '<span class="ui-text">Enviar seleção</span></button>' +
        '<button type="button" class="btn small" id="netMkdirBtn">' + ic('plus') + '<span class="ui-text">Nova pasta</span></button>' +
        '<button type="button" class="btn small" id="netSyncBtn">' + ic('sync') + '<span class="ui-text">Sincronizar pasta</span></button>' +
        '<button type="button" class="btn small ghost-btn" id="netReloadBtn" title="Atualizar">' + ic('refresh') + '</button>' +
        '<button type="button" class="btn small ghost-btn" id="netClosePeerBtn" title="Fechar navegação">' + ic('close') + '</button></div></div>';
      if (!p.paired) {
        html += '<div class="hint">Este par ainda não está pareado. Use "Parear" para acessar os arquivos compartilhados por ele.</div>';
      } else if (U.netBrowse) {
        const entries = U.netBrowse.entries || [];
        if (!entries.length) html += '<div class="side-empty">Pasta remota vazia.</div>';
        for (const e of entries) {
          const iconName = e.isDir ? 'folder' : (e.category === 'image' ? 'image' : e.category === 'video' ? 'video' : e.category === 'audio' ? 'audio' : e.category === 'document' ? 'document' : 'file');
          html += '<div style="display:flex;align-items:center;gap:.5rem;padding:.32rem .45rem;border:1px solid var(--border-soft);border-radius:6px;background:var(--bg-panel-alt)">' +
            '<span style="display:inline-flex;color:' + (e.isDir ? 'var(--warn)' : 'var(--accent)') + '">' + ic(iconName) + '</span>' +
            '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.86rem" title="' + esc(e.path) + '">' + esc(e.name) + '</span>' +
            '<span class="hint" style="flex-shrink:0">' + (e.isDir ? 'pasta' : humanSize(e.size || 0)) + '</span>' +
            (e.isDir
              ? '<button type="button" class="btn small ghost-btn" data-net-open="' + esc(e.path) + '" title="Abrir pasta remota">' + ic('folder-open') + '</button>'
              : '<button type="button" class="btn small accent-btn" data-net-download="' + esc(e.path) + '" title="Baixar para o computador">' + ic('download') + '<span class="ui-text">Baixar</span></button>') +
            '<button type="button" class="btn small ghost-btn" data-net-rename="' + esc(e.path) + '" title="Renomear no par">' + ic('rename') + '</button>' +
            '<button type="button" class="btn small ghost-btn" data-net-delete="' + esc(e.path) + '" title="Excluir no par">' + ic('trash') + '</button></div>';
        }
      }
      html += '</div>';
    }
    rows.innerHTML = html;
    bindNetworkRows();
  }
  function relTime(secs) {
    if (!secs) return 'agora';
    const d = Math.max(0, Math.floor(Date.now() / 1000) - Number(secs));
    return d < 5 ? 'agora' : d < 60 ? 'há ' + d + 's' : 'há ' + Math.floor(d / 60) + ' min';
  }
  function bindNetworkRows() {
    const rows = $('#rows');
    const on = (id, fn) => { const el = $('#' + id, rows); if (el) el.onclick = (e) => { e.stopPropagation(); fn(e); }; };
    on('netConfigBtn', openNetworkConfigDialog);
    on('netAddPeerBtn', openAddPeerDialog);
    on('netRefreshBtn', () => { loadNetwork().then(() => toast('Rede atualizada', 'ok')); });
    on('netUpBtn', () => { if (U.netBrowse && U.netBrowse.parent) browsePeer(U.netSelectedPeer, U.netBrowse.parent); });
    on('netUploadBtn', () => U.netSelectedPeer && openUploadDialog(U.netSelectedPeer));
    on('netMkdirBtn', () => mkdirRemote());
    on('netSyncBtn', () => U.netSelectedPeer && openSyncDialog(U.netSelectedPeer));
    on('netReloadBtn', () => U.netSelectedPeer && browsePeer(U.netSelectedPeer, U.netPath || ''));
    on('netClosePeerBtn', () => { U.netSelectedPeer = null; U.netBrowse = null; renderNetwork(); });
    $$('[data-peer-open]', rows).forEach((b) => b.onclick = (e) => { e.stopPropagation(); const p = U.peers.find((x) => x.id === b.dataset.peerOpen); if (p) openPeerView(p); });
    $$('[data-peer-pair]', rows).forEach((b) => b.onclick = (e) => { e.stopPropagation(); const p = U.peers.find((x) => x.id === b.dataset.peerPair); if (p) openPairDialog(p); });
    $$('[data-peer-sync]', rows).forEach((b) => b.onclick = (e) => { e.stopPropagation(); const p = U.peers.find((x) => x.id === b.dataset.peerSync); if (p) openSyncDialog(p); });
    $$('[data-peer-more]', rows).forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const p = U.peers.find((x) => x.id === b.dataset.peerMore); if (!p) return;
      openContextAt(b, [
        { label: p.paired ? 'Abrir arquivos' : 'Parear…', icon: 'folder-open', action: () => p.paired ? openPeerView(p) : openPairDialog(p) },
        { label: 'Parear / trocar senha…', icon: 'key', action: () => openPairDialog(p, true) },
        { label: 'Sincronizar pasta do par…', icon: 'sync', disabled: !p.paired, action: () => openSyncDialog(p) },
        { label: 'Enviar arquivos da seleção…', icon: 'send', disabled: !p.paired, action: () => openUploadDialog(p) },
        { separator: true },
        { label: 'Copiar endereço', icon: 'copy', action: () => copyText('http://' + p.host + ':' + peerPort(p)) },
        { label: 'Propriedades do par', icon: 'info', action: () => openModal({ title: 'Par ' + p.name, icon: 'peers', size: 'narrow', bodyHtml: '<div class="kv">' + Object.entries({ Nome: p.name, ID: p.id, Host: p.host, Porta: peerPort(p), Versão: p.version || '—', Senha: p.passwordRequired ? 'exige' : 'não exige', Escrita: p.allowWrite ? 'permitida' : 'somente leitura', Pareado: p.paired ? 'sim' : 'não', 'Visto': relTime(p.lastSeen), 'Mesmo dispositivo': p.sameDevice ? 'sim (celular/tablet)' : 'não' }).map(([k, v]) => '<span class="k">' + esc(k) + '</span><span class="v">' + esc(String(v)) + '</span>').join('') + '</div>', footHtml: '<button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>' }) },
        { label: 'Desparear / esquecer', icon: 'close', danger: true, action: () => forgetPeer(p) },
      ]);
    });
    $$('[data-net-open]', rows).forEach((b) => b.onclick = () => browsePeer(U.netSelectedPeer, b.dataset.netOpen));
    $$('[data-net-download]', rows).forEach((b) => b.onclick = () => openDownloadDialog(U.netSelectedPeer, b.dataset.netDownload));
    $$('[data-net-rename]', rows).forEach((b) => b.onclick = () => {
      const p = U.netSelectedPeer; const path = b.dataset.netRename;
      openModal({ title: 'Renomear no par', icon: 'rename', size: 'narrow', bodyHtml: '<div class="field"><span>Novo nome</span><input id="nrName" class="input" value="' + esc(baseName(path)) + '"></div>', footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="nrOk">Renomear</button>' });
      $('#nrOk').onclick = async () => {
        try { const r = await rpc('network.rename', { host: p.host, port: peerPort(p), id: p.id, path, name: $('#nrName').value.trim() }); if (r && r.ok === false) throw new Error(r.message || 'falha'); toast('Renomeado no par', 'ok'); closeModal(); browsePeer(p, U.netPath); } catch (e) { toast(e.message, 'error'); }
      };
    });
    $$('[data-net-delete]', rows).forEach((b) => b.onclick = () => {
      const p = U.netSelectedPeer; const path = b.dataset.netDelete;
      confirmDialog('Excluir no par', 'Excluir <strong>' + esc(baseName(path)) + '</strong> no dispositivo remoto? O par precisa permitir escrita.', 'Excluir', async () => {
        try { const r = await rpc('network.delete', { host: p.host, port: peerPort(p), id: p.id, path }); if (r && r.ok === false) throw new Error(r.message || 'falha'); toast('Excluído no par', 'ok'); browsePeer(p, U.netPath); } catch (e) { toast(e.message, 'error'); }
      }, true);
    });
  }

  function openNetworkConfigDialog() {
    const st = U.settings || {}; const peer = st.peer || {};
    openModal({
      title: 'Configurar este dispositivo', icon: 'settings', size: 'narrow',
      bodyHtml: '<div class="field"><span>Nome na rede</span><input id="ncName" class="input" value="' + esc(peer.name || '') + '"></div>' +
        '<div class="field"><span>Senha para parear (opcional)</span><input id="ncPass" class="input" type="text" value="' + esc(peer.password || '') + '" placeholder="vazio = sem senha (somente leitura)" autocomplete="off"></div>' +
        '<label class="monitor-opt"><input type="checkbox" id="ncWrite"' + (peer.allowWrite ? ' checked' : '') + '><span class="mon-name">Permitir que pares pareados escrevam (enviar, renomear, excluir)</span></label>' +
        '<label class="monitor-opt"><input type="checkbox" id="ncDiscover"' + (peer.discover !== false ? ' checked' : '') + '><span class="mon-name">Descoberta automática na rede local (UDP)</span></label>' +
        '<div class="field"><span>Porta do serviço de pares (0 = a mesma do app, ' + (U.netStatus ? U.netStatus.appPort : '') + ')</span><input id="ncPort" class="input" type="number" min="0" max="65535" value="' + (peer.port || 0) + '"></div>' +
        '<div class="field"><span>Pasta compartilhada com os pares</span><input id="ncRoot" class="input" value="' + esc(st.peerRoot || U.home) + '"></div>' +
        '<div class="hint">' + ic('info') + ' A senha é combinada verbalmente com a outra pessoa e enviada pela rede local sem TLS (ainda não há criptografia). Sem senha, o par só pode ler. "Permitir escrita" vale para todos os pares pareados.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="ncOk">' + ic('check') + '<span>Salvar</span></button>',
    });
    $('#ncOk').onclick = async () => {
      try {
        const r = await rpc('network.setConfig', { name: $('#ncName').value.trim(), password: $('#ncPass').value, allowWrite: $('#ncWrite').checked, discover: $('#ncDiscover').checked, listenPort: Number($('#ncPort').value) || 0, root: $('#ncRoot').value.trim() });
        U.netStatus = r; U.settings.peer = Object.assign({}, U.settings.peer, { name: $('#ncName').value.trim(), password: $('#ncPass').value, allowWrite: $('#ncWrite').checked, discover: $('#ncDiscover').checked, port: Number($('#ncPort').value) || 0 }); U.settings.peerRoot = $('#ncRoot').value.trim();
        toast('Configuração de rede salva', 'ok'); closeModal(); loadNetwork();
      } catch (e) { toast(e.message, 'error'); }
    };
  }
  function openAddPeerDialog() {
    openModal({
      title: 'Adicionar par por IP', icon: 'plus', size: 'narrow',
      bodyHtml: '<div class="hint">Use quando a descoberta automática não encontrar o outro dispositivo (redes diferentes, VPN, USB tethering etc.). Informe o IP e a porta onde o Wallpcore está rodando no outro dispositivo.</div>' +
        '<div class="field"><span>Endereço IP / host</span><input id="apHost" class="input" placeholder="192.168.0.20"></div>' +
        '<div class="field"><span>Porta</span><input id="apPort" class="input" type="number" min="1" max="65535" value="' + ((U.netStatus && U.netStatus.port) || 47830) + '"></div>' +
        '<div class="field"><span>Nome (opcional)</span><input id="apName" class="input" placeholder="Notebook da sala"></div>' +
        '<div class="field"><span>Senha do par (opcional, para já parear)</span><input id="apPass" class="input" type="text" autocomplete="off"></div>' +
        '<div class="hint">Este dispositivo nunca conecta a si mesmo: o próprio IP/ID é ignorado.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn" id="apAddOnly">Só adicionar</button><button type="button" class="btn accent-btn" id="apOk">' + ic('key') + '<span>Adicionar e parear</span></button>',
    });
    const gather = () => ({ host: $('#apHost').value.trim(), port: Number($('#apPort').value) || 0, name: $('#apName').value.trim(), password: $('#apPass').value });
    $('#apAddOnly').onclick = async () => {
      const g = gather(); if (!g.host) { toast('Informe o IP/host', 'info'); return; }
      try { const r = await rpc('network.addManual', { host: g.host, port: g.port, name: g.name || undefined }); toast(r.message || 'Par adicionado', 'ok'); closeModal(); loadNetwork(); } catch (e) { toast(e.message, 'error'); }
    };
    $('#apOk').onclick = async () => {
      const g = gather(); if (!g.host) { toast('Informe o IP/host', 'info'); return; }
      try {
        const r = await rpc('network.pair', { host: g.host, port: g.port, password: g.password || undefined });
        toast(r.message || 'Pareado', 'ok'); closeModal(); await rpc('network.addManual', { host: g.host, port: g.port, name: g.name || (r.peer && r.peer.name) || undefined, id: r.peer && r.peer.id }).catch(() => {}); loadNetwork();
      } catch (e) { toast(e.message, 'error'); }
    };
  }
  function openPairDialog(peer, change) {
    openModal({
      title: (peer.paired && !change ? 'Parear com ' : 'Parear / trocar senha — ') + peer.name, icon: 'key', size: 'narrow',
      bodyHtml: '<div class="kv"><span class="k">Dispositivo</span><span class="v">' + esc(peer.name) + '</span><span class="k">Endereço</span><span class="v">' + esc(peer.host) + ':' + peerPort(peer) + '</span><span class="k">Situação</span><span class="v">' + (peer.paired ? 'já pareado' : 'não pareado') + '</span><span class="k">Proteção</span><span class="v">' + (peer.passwordRequired ? 'exige senha para parear' : 'sem senha (somente leitura)') + '</span><span class="k">Escrita liberada</span><span class="v">' + (peer.allowWrite ? 'sim' : 'não') + '</span></div>' +
        '<div class="field"><span>Senha do par ' + (peer.passwordRequired ? '(obrigatória)' : '(deixe vazio se o par não usa senha)') + '</span><input id="pdPass" class="input" type="text" autocomplete="off" placeholder="combine a senha com a outra pessoa"></div>' +
        '<div class="hint">O pareamento adiciona o ID deste par à sua lista de pares confiáveis. A senha fica apenas nesta execução; se o par mudar de IP, informe a senha novamente ao parear.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button>' + (peer.paired ? '<button type="button" class="btn danger-btn" id="pdForget">Desparear</button>' : '') + '<button type="button" class="btn accent-btn" id="pdOk">' + ic('key') + '<span>Parear</span></button>',
    });
    const fg = $('#pdForget'); if (fg) fg.onclick = () => { closeModal(); forgetPeer(peer); };
    $('#pdOk').onclick = async () => {
      const pass = $('#pdPass').value;
      if (peer.passwordRequired && !pass && !(U.settings && U.settings.peer && U.settings.peer.password === pass)) {
        // o par pode ser este mesmo dispositivo? nunca; ainda assim tenta e deixa o erro explicar
      }
      try { const r = await rpc('network.pair', { host: peer.host, port: peerPort(peer), password: pass || undefined, id: peer.id }); toast(r.message || 'Pareado', 'ok'); closeModal(); await loadNetwork(); }
      catch (e) { toast(e.message || String(e), 'error'); }
    };
  }
  function forgetPeer(peer) {
    confirmDialog('Desparear', 'Remover o pareamento com <strong>' + esc(peer.name) + '</strong>? Você pode parear de novo depois.', 'Desparear', async () => {
      const r = await rpc('network.forget', { id: peer.id, host: peer.host }); toast(r.message || 'Pareamento removido', 'ok');
      if (U.netSelectedPeer && U.netSelectedPeer.id === peer.id) { U.netSelectedPeer = null; U.netBrowse = null; }
      await loadNetwork();
    }, true);
  }
  function defaultDownloadDir() { const p = (U.places || []).find((x) => x.id === 'downloads'); return (p && p.path) || (U.home + '/Downloads'); }
  function openDownloadDialog(peer, remotePath) {
    const def = defaultDownloadDir();
    openModal({
      title: 'Baixar do par', icon: 'download', size: 'narrow',
      bodyHtml: '<div class="field"><span>Arquivo remoto</span><div class="hint">' + esc(remotePath) + '</div></div><div class="field"><span>Salvar na pasta</span><input id="dlDest" class="input" value="' + esc(def) + '"></div><div class="hint">Se já existir um arquivo com o mesmo nome, um nome único é gerado automaticamente.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="dlOk">' + ic('download') + '<span>Baixar</span></button>',
    });
    $('#dlOk').onclick = async () => {
      const destDir = $('#dlDest').value.trim(); if (!destDir) return;
      try { setStatusFlash('Baixando…'); const r = await rpc('network.download', { host: peer.host, port: peerPort(peer), id: peer.id, path: remotePath, destDir }); toast((r.message || 'Baixado') + ' → ' + r.path, 'ok'); closeModal(); loadLeftData(); }
      catch (e) { toast(e.message, 'error'); } finally { setStatusFlash(''); }
    };
  }
  function openSyncDialog(peer) {
    const dest = (U.home || '/home') + '/Wallpcore/' + String(peer.name || 'par').replace(/[^\w.-]+/g, '_');
    openModal({
      title: 'Sincronizar pasta de ' + peer.name, icon: 'sync', size: 'narrow',
      bodyHtml: '<div class="hint">Espelha (baixa) os arquivos da pasta remota para a pasta local. Arquivos já presentes com o mesmo tamanho são pulados (sincronização incremental).</div>' +
        '<div class="field"><span>Pasta remota (vazio = raiz compartilhada do par)</span><input id="syRemote" class="input" value="' + esc(U.netPath || '') + '"></div>' +
        '<div class="field"><span>Pasta local de destino</span><input id="syDest" class="input" value="' + esc(dest) + '"></div>' +
        '<div class="field"><span>Máximo de arquivos</span><input id="syMax" class="input" type="number" min="1" max="100000" value="2000"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="syOk">' + ic('sync') + '<span>Sincronizar</span></button>',
    });
    $('#syOk').onclick = async () => {
      const btn = $('#syOk'); btn.disabled = true; setStatusFlash('Sincronizando com ' + peer.name + '…');
      try {
        const r = await rpc('network.sync', { host: peer.host, port: peerPort(peer), id: peer.id, remotePath: $('#syRemote').value.trim(), destDir: $('#syDest').value.trim(), maxFiles: Number($('#syMax').value) || 2000 });
        toast(r.message || 'Sincronização concluída', r.ok === false ? 'info' : 'ok');
        if (r.failed && r.failed.length) console.warn('Falhas na sincronização', r.failed);
        closeModal(); loadLeftData();
      } catch (e) { toast(e.message, 'error'); } finally { btn.disabled = false; setStatusFlash(''); }
    };
  }
  async function openUploadDialog(peer) {
    const files = selectedEntries().filter((e) => !e.isDir).map((e) => e.path);
    if (!files.length) { toast('Selecione na pasta local os arquivos que deseja enviar (a seleção é mantida ao trocar para a aba Rede local)', 'info'); return; }
    const remoteDir = (U.netBrowse && U.netBrowse.path) || U.netPath || '';
    openModal({
      title: 'Enviar arquivos para ' + peer.name, icon: 'send', size: 'narrow',
      bodyHtml: '<div class="field"><span>Arquivos (' + files.length + ')</span><div class="hint">' + files.map((f) => esc(baseName(f))).join(', ') + '</div></div>' +
        '<div class="field"><span>Pasta remota de destino (o par precisa permitir escrita)</span><input id="upDir" class="input" value="' + esc(remoteDir) + '" placeholder="vazio = raiz compartilhada"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="upOk">' + ic('send') + '<span>Enviar</span></button>',
    });
    $('#upOk').onclick = async () => {
      const btn = $('#upOk'); btn.disabled = true; setStatusFlash('Enviando para ' + peer.name + '…');
      try {
        const r = await rpc('network.upload', { host: peer.host, port: peerPort(peer), id: peer.id, remoteDir: $('#upDir').value.trim(), files });
        toast(r.message || 'Envio concluído', r.ok === false ? 'error' : 'ok'); closeModal();
        if (U.netSelectedPeer && U.netSelectedPeer.id === peer.id) browsePeer(peer, U.netPath || '');
      } catch (e) { toast(e.message, 'error'); } finally { btn.disabled = false; setStatusFlash(''); }
    };
  }
  function mkdirRemote() {
    const p = U.netSelectedPeer; if (!p) return;
    const curRemote = (U.netBrowse && U.netBrowse.path) || U.netPath || '';
    openModal({ title: 'Nova pasta em ' + p.name, icon: 'folder', size: 'narrow', bodyHtml: '<div class="field"><span>Nome da pasta</span><input id="nmName" class="input" placeholder="Nova pasta"></div><div class="hint">Pasta remota atual: ' + esc(curRemote || 'raiz compartilhada') + '</div>', footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="nmOk">Criar</button>' });
    $('#nmOk').onclick = async () => {
      const name = $('#nmName').value.trim(); if (!name) return;
      if (name.includes('/')) { toast('O nome da pasta não pode conter /', 'info'); return; }
      const remote = curRemote ? (curRemote.replace(/\/+$/, '') + '/' + name) : name;
      try { const r = await rpc('network.mkdir', { host: p.host, port: peerPort(p), id: p.id, path: remote }); if (r && r.ok === false) throw new Error(r.message || 'falha'); toast('Pasta criada no par', 'ok'); closeModal(); browsePeer(p, U.netPath); } catch (e) { toast(e.message, 'error'); }
    };
  }

  // ------------------------------------------------------------------ CONEXÕES (FTP / SMB / WebDAV / Nuvem / Pares)
  function buildUri(proto, f) {
    const host = f.host || ''; const port = f.port ? ':' + f.port : ''; const user = f.user ? encodeURIComponent(f.user) + '@' : '';
    const path = (f.path || '').replace(/^\/+/, '');
    if (proto === 'ftp') return 'ftp://' + user + host + port + '/' + path;
    if (proto === 'smb') return 'smb://' + user + host + port + '/' + path;
    if (proto === 'webdav') return (f.secure ? 'davs://' : 'dav://') + user + host + port + '/' + path;
    return path;
  }
  function localNetInfo() {
    const st = U.netStatus || {};
    const ips = Array.isArray(st.ips) ? st.ips.filter((ip) => ip && !String(ip).startsWith('127.')) : [];
    const ip = st.primaryIp || ips[0] || '';
    const mdns = st.mdns || '';
    const hostname = st.hostname || '';
    return { ip, ips, mdns, hostname };
  }

  function protocolFieldsHtml(proto, f) {
    f = f || {};
    const net = localNetInfo();
    const hostPlaceholder = net.ip || '192.168.0.10';
    const exts = { ftp: 'ftp://usuario@servidor:21/caminho', smb: 'smb://usuario@servidor/recursos', webdav: 'dav(s)://servidor:porta/caminho' };
    return '<div class="form-grid">' +
      '<label class="field"><span>Rótulo</span><input id="cfLabel" class="input" value="' + esc(f.label || '') + '" placeholder="' + ({ ftp: 'Meu FTP', smb: 'Servidor da sala', webdav: 'Nextcloud', cloud: 'Minha nuvem' }[proto] || '') + '"></label>' +
      (proto !== 'cloud' ? '<label class="field"><span>Servidor / host</span><input id="cfHost" class="input" value="' + esc(f.host || '') + '" placeholder="' + esc(hostPlaceholder) + '"></label>' +
        '<label class="field"><span>Porta (opcional)</span><input id="cfPort" class="input" type="number" value="' + esc(f.port || '') + '" placeholder="' + (proto === 'ftp' ? '21' : proto === 'webdav' ? '5006' : '445') + '"></label>' +
        '<label class="field"><span>Usuário (opcional)</span><input id="cfUser" class="input" value="' + esc(f.user || '') + '"></label>' : '') +
      '<label class="field full"><span>' + (proto === 'cloud' ? 'Pasta local ou URI da conta (gvfs)' : 'Caminho / recurso') + '</span><input id="cfPath" class="input" value="' + esc(f.path || '') + '" placeholder="' + (proto === 'cloud' ? '/run/user/1000/gvfs/... ou /home/usuário/OneDrive' : 'pasta/compartilhada') + '"></label>' +
      (proto === 'webdav' ? '<label class="monitor-opt full"><input type="checkbox" id="cfSecure"' + (f.secure ? ' checked' : '') + '><span class="mon-name">Usar conexão segura (davs:// HTTPS)</span></label>' : '') +
      '</div><div class="hint">A senha não é salva pelo Wallpcore: o gerenciador de arquivos (gvfs) pede a senha ao abrir a conexão. Ex.: ' + esc(exts[proto] || 'URI do gvfs') +
      (proto !== 'cloud' && net.ip ? ' · Este PC: <code>' + esc(net.ip) + '</code>' + (net.mdns ? ' / <code>' + esc(net.mdns) + '</code>' : '') : '') + '</div>' +
      (proto !== 'cloud' ? '<div class="hint" style="margin-top:.45rem"><button type="button" class="btn small" data-tut="' + esc(proto) + '">' + ic('help') + '<span>Como criar ' + esc((proto || '').toUpperCase()) + '? Passo a passo</span></button></div>' : '');
  }

  function openConnectionTutorial(proto) {
    const names = { ftp: 'FTP', smb: 'SMB', webdav: 'WebDAV', peer: 'Par do Wallpcore (P2P)' };
    const p = names[proto] ? proto : 'ftp';
    const net = localNetInfo();
    const ipEx = net.ip || '192.168.0.10';
    const nameEx = net.mdns || 'gamer.local';
    const hostBox = '<div class="tut-box tut-host"><strong>Este computador agora:</strong> ' +
      (net.ip ? 'IP <code>' + esc(net.ip) + '</code> <button type="button" class="btn small" data-copy-net="ip">' + ic('copy') + '<span>Copiar IP</span></button>' : '<span>IP não detectado</span>') +
      (net.mdns ? ' · nome na rede <code>' + esc(net.mdns) + '</code> <button type="button" class="btn small" data-copy-net="mdns">' + ic('copy') + '<span>Copiar nome</span></button>' : '') +
      '<br><span class="muted-note">O IP pode mudar ao reiniciar o roteador; o nome <code>.local</code> (mDNS/Avahi) tende a continuar o mesmo em aparelhos que o resolvem. Para FTPS, use o certificado com o nome da rede ou deixe o Wallpcore/script atualizar o certificado.</span></div>';
    const iconOf = (k) => k === 'peer' ? 'peers' : k;
    const switcher = '<div class="chips-row" style="margin-bottom:.65rem">' + ['ftp', 'smb', 'webdav', 'peer'].map((k) =>
      '<button type="button" class="btn small' + (k === p ? ' active-state' : '') + '" data-tut-switch="' + k + '">' + ic(iconOf(k)) + '<span>' + esc(names[k]) + '</span></button>'
    ).join('') + '</div>';
    let body = '';
    if (p === 'ftp') {
      body =
        '<p>O <strong>FTP</strong> compartilha uma pasta entre computadores/celulares na mesma rede Wi-Fi ou cabo. Um aparelho é o <strong>servidor</strong> (onde ficam os arquivos) e o outro é o <strong>cliente</strong> (o Wallpcore).</p>' +
        '<ol class="tutorial-steps">' +
        '<li><strong>Escolha o aparelho servidor e descubra o IP local.</strong> Neste PC: <code>' + esc(ipEx) + '</code>' + (net.mdns ? ' ou <code>' + esc(nameEx) + '</code>' : '') + '. No Linux: <code>hostname -I</code>; no Windows: <code>ipconfig</code>. Os dois aparelhos precisam estar na mesma rede (ex.: <code>192.168.15.x</code>).</li>' +
        '<li><strong>Instale e inicie um servidor FTP no aparelho escolhido.</strong>' +
          '<div class="tut-box"><strong>Ubuntu/Debian (vsftpd):</strong><br><code>sudo apt install vsftpd</code><br>Em <code>/etc/vsftpd.conf</code> ajuste: <code>listen=YES</code>, <code>local_enable=YES</code>, <code>write_enable=YES</code>, <code>pasv_enable=YES</code>, <code>pasv_min_port=40000</code>, <code>pasv_max_port=40100</code><br><code>sudo systemctl restart vsftpd</code></div>' +
          '<div class="tut-box"><strong>Teste rápido com Python (qualquer sistema):</strong><br><code>python3 -m pip install pyftpdlib</code><br><code>python3 -m pyftpdlib -p 2121 -w -d /caminho/da/pasta</code><br>Use a porta <code>2121</code> no Wallpcore neste teste; em produção prefira usuário/senha e um servidor dedicado.</div>' +
          '<div class="tut-box"><strong>Windows:</strong> instale o FileZilla Server ou ative o servidor FTP no IIS e aponte para a pasta compartilhada.</div>' +
        '</li>' +
        '<li><strong>Crie usuário e senha e restrinja a pasta compartilhada.</strong> Evite compartilhar a pasta pessoal inteira; em rede pública não use FTP sem criptografia (prefira FTPS ou SMB/WebDAV com HTTPS).</li>' +
        '<li><strong>Libere o firewall.</strong> Ubuntu: <code>sudo ufw allow 21/tcp</code> e <code>sudo ufw allow 40000:40100/tcp</code>. Windows: permita as portas TCP 21 e 40000–40100 no Firewall do Windows Defender.</li>' +
        '<li><strong>Teste de outro aparelho.</strong> No terminal: <code>ftp ' + esc(ipEx) + '</code> ou use o FileZilla com host, porta 21, usuário e senha. Se conectar, o servidor está pronto.</li>' +
        '<li><strong>Adicione no Wallpcore.</strong> Clique com o botão direito em <strong>FTP</strong> (painel esquerdo) → <strong>Nova conexão FTP…</strong> (ou <strong>Criar… → FTP</strong>). Preencha:<br>• <strong>Rótulo</strong>: nome exibido no painel (ex.: Meu FTP).<br>• <strong>Servidor / host</strong>: <code>' + esc(ipEx) + '</code>' + (net.mdns ? ' (ou <code>' + esc(nameEx) + '</code>, se o outro aparelho resolver mDNS)' : '') + '.<br>• <strong>Porta</strong>: <code>21</code> (ou deixe em branco para o padrão; no teste Python use <code>2121</code>).<br>• <strong>Usuário</strong>: o usuário criado no passo 3 (ou deixe em branco para anônimo).<br>• <strong>Caminho / recurso</strong>: subpasta opcional (ex.: <code>documentos</code>).<br>Clique em <strong>Abrir agora</strong> ou <strong>Salvar nos acessos</strong>.</li>' +
        '<li><strong>Se não conectar:</strong> confira o IP, se o serviço está rodando (<code>systemctl status vsftpd</code>), firewall/portas passivas, permissões da pasta e se os aparelhos estão na mesma rede. O gvfs do GNOME pede a senha ao abrir; o Wallpcore não salva senhas.</li>' +
        '</ol>';
    } else if (p === 'smb') {
      body =
        '<p>O <strong>SMB</strong> é o compartilhamento nativo do Windows e também funciona via Samba no Linux/macOS, nas mesmas redes Wi-Fi ou cabo.</p>' +
        '<ol class="tutorial-steps">' +
        '<li><strong>No Windows (servidor):</strong> clique com o botão direito na pasta → <strong>Propriedades → Compartilhamento → Compartilhar…</strong>, adicione o usuário e anote o nome do PC/IP (<code>ipconfig</code>). Em <strong>Rede e Internet → Configurações de compartilhamento</strong>, ative descoberta de rede e compartilhamento de arquivos.</li>' +
        '<li><strong>No Linux (Samba):</strong> <div class="tut-box"><code>sudo apt install samba</code><br>Adicione em <code>/etc/samba/smb.conf</code>:<br><code>[publica]</code><br><code>path = /srv/publica</code><br><code>read only = no</code><br><code>browsable = yes</code><br><code>sudo systemctl restart smbd</code><br><code>sudo smbpasswd -a seu_usuario</code></div></li>' +
        '<li><strong>Libere o firewall:</strong> porta TCP <code>445</code> (e <code>139</code> apenas em redes legadas). No Windows, permita Compartilhamento de Arquivos e Impressoras.</li>' +
        '<li><strong>Teste de outro aparelho:</strong> no Linux use <code>smbclient -L //' + esc(ipEx) + ' -U usuario</code>; no Windows, abra <code>\\\\' + esc(ipEx) + '\\publica</code> no Explorador de Arquivos (se o servidor for este PC).</li>' +
        '<li><strong>Adicione no Wallpcore:</strong> botão direito em <strong>SMB</strong> → <strong>Nova conexão SMB…</strong> (ou <strong>Criar… → SMB</strong>). Preencha:<br>• <strong>Servidor / host</strong>: IP ou nome do PC (ex.: <code>' + esc(ipEx) + '</code>' + (net.mdns ? ', <code>' + esc(nameEx) + '</code>' : '') + ' ou <code>DESKTOP-ABC</code>).<br>• <strong>Porta</strong>: <code>445</code> (opcional).<br>• <strong>Usuário</strong>: usuário do Windows/Samba (em Windows pode ser <code>NOME-DO-PC\\\\usuario</code>).<br>• <strong>Caminho / recurso</strong>: nome do compartilhamento (ex.: <code>publica</code>).<br>Clique em <strong>Abrir agora</strong> ou <strong>Salvar nos acessos</strong>.</li>' +
        '<li><strong>Se não conectar:</strong> verifique se o PC está ligado/desbloqueado, firewall 445, permissões da pasta, usuário/senha e se ambos estão na mesma rede. A senha é pedida pelo gvfs do GNOME ao abrir; o Wallpcore não a armazena.</li>' +
        '</ol>';
    } else if (p === 'webdav') {
      body =
        '<p>O <strong>WebDAV</strong> compartilha arquivos via HTTP/HTTPS. É usado por Nextcloud, OwnCloud, Synology, servidores Apache/Nginx e serviços de hospedagem.</p>' +
        '<ol class="tutorial-steps">' +
        '<li><strong>Tenha um servidor WebDAV:</strong> no Nextcloud/OwnCloud a URL costuma ser <code>https://nuvem.exemplo/remote.php/dav/files/SEU_USUARIO/</code>; no Synology ative WebDAV em Painel de Controle → Serviços de Arquivo. Para testar localmente: <div class="tut-box"><code>rclone serve webdav /caminho/da/pasta --addr :8080</code></div></li>' +
        '<li><strong>Descubra servidor, porta e caminho:</strong> se usar HTTPS, marque a opção de conexão segura; a porta padrão HTTPS é <code>443</code> (ou <code>5006</code>/<code>8080</code> conforme o servidor). Em Nextcloud com verificação em duas etapas, crie uma <strong>senha de app</strong> nas configurações de segurança.</li>' +
        '<li><strong>Libere o firewall</strong> para a porta HTTP/HTTPS escolhida e use certificado válido (evite ignorar avisos de certificado).</li>' +
        '<li><strong>Teste de outro aparelho:</strong> <code>curl -u usuario:senha -X PROPFIND https://nuvem.exemplo/remote.php/dav/files/usuario/</code> deve responder com status HTTP (200/207).</li>' +
        '<li><strong>Adicione no Wallpcore:</strong> botão direito em <strong>WebDAV</strong> → <strong>Nova conexão WebDAV…</strong> (ou <strong>Criar… → WebDAV</strong>). Preencha:<br>• <strong>Servidor / host</strong>: domínio/IP sem <code>https://</code> (ex.: <code>nuvem.exemplo</code>).<br>• <strong>Porta</strong>: <code>443</code> para HTTPS (ou a porta do servidor).<br>• <strong>Usuário</strong>: login/e-mail da conta.<br>• <strong>Caminho / recurso</strong>: caminho WebDAV (ex.: <code>remote.php/dav/files/usuario</code>).<br>• Marque <strong>Usar conexão segura (davs:// HTTPS)</strong> quando o servidor usar HTTPS.<br>Clique em <strong>Abrir agora</strong> ou <strong>Salvar nos acessos</strong>.</li>' +
        '<li><strong>Se não conectar:</strong> confira URL/caminho, porta, HTTPS x HTTP, usuário/senha (ou senha de app), certificado e firewall. O gvfs do GNOME pede a senha ao abrir; o Wallpcore não a armazena.</li>' +
        '</ol>';
    } else {
      body =
        '<p>O <strong>Par do Wallpcore</strong> conecta dois dispositivos que tenham o Wallpcore Manager instalado na mesma rede local, sem depender de servidor externo.</p>' +
        '<ol class="tutorial-steps">' +
        '<li><strong>Instale e abra o Wallpcore Manager nos dois dispositivos</strong> (computadores, notebooks etc.) conectados à mesma rede Wi-Fi ou cabo.</li>' +
        '<li><strong>Aguarde a descoberta automática:</strong> cada instância se anuncia na rede local (UDP) e os pares aparecem sozinhos em <strong>Rede local</strong> em até ~5 segundos.</li>' +
        '<li><strong>Pareie:</strong> clique com o botão direito no par → <strong>Parear…</strong>. Se o outro dispositivo definiu uma senha de pareamento, informe-a. O Wallpcore nunca conecta a um par que seja ele mesmo.</li>' +
        '<li><strong>Defina permissões:</strong> no dispositivo que compartilha, escolha a pasta raiz e se os pares podem apenas ler ou também gravar. Use <strong>Configurações → Rede local</strong> para nome, senha e permissão.</li>' +
        '<li><strong>Use os arquivos:</strong> botão direito no par → <strong>Abrir arquivos do par</strong>, <strong>Sincronizar pasta do par…</strong> ou <strong>Enviar arquivos da seleção…</strong>.</li>' +
        '<li><strong>Não apareceu automaticamente?</strong> Verifique se o firewall permite a porta TCP do app (padrão <code>47830</code>) e a descoberta UDP, se o roteador não tem isolamento de clientes (AP isolation) e se estão na mesma sub-rede. Como alternativa use <strong>Criar… → Par do Wallpcore (por IP)</strong> com o IP e a porta mostrados em <strong>Rede local → Dispositivo</strong> no outro aparelho.</li>' +
        '</ol>';
    }
    body += '<div class="tut-warn">O Wallpcore usa o gvfs do GNOME para conexões FTP/SMB/WebDAV e o gerenciador de senhas do sistema quando necessário. Senhas não são gravadas pelo app.</div>';
    openModal({
      title: 'Como criar ' + names[p] + ' · Passo a passo',
      icon: iconOf(p), size: 'wide',
      bodyHtml: switcher + '<div class="tutorial">' + hostBox + body + '</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button><button type="button" class="btn accent-btn" id="tutCreate">' + ic('plus') + '<span>' + (p === 'peer' ? 'Criar par por IP…' : 'Nova conexão ' + names[p] + '…') + '</span></button>',
    });
    $$('[data-tut-switch]', $('#modalBody')).forEach((b) => b.onclick = () => openConnectionTutorial(b.dataset.tutSwitch));
    $$('[data-copy-net]', $('#modalBody')).forEach((b) => b.onclick = () => {
      const val = b.dataset.copyNet === 'mdns' ? net.mdns : net.ip;
      if (val) copyText(val);
    });
    const createBtn = $('#tutCreate');
    if (createBtn) createBtn.onclick = () => { closeModal(); if (p === 'peer') openCreateConnectionDialog('peer'); else openProtocolDialog(p); };
  }
  async function addSideItem(item) {
    const list = (U.settings.leftItems || []).slice();
    item.id = item.id || ('s' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
    item.visible = true;
    list.push(item);
    await patchSettings({ leftItems: list });
    await loadLeftData();
    return item;
  }
  function openProtocolDialog(proto, prefill) {
    const names = { ftp: 'FTP', smb: 'SMB', webdav: 'WebDAV' };
    openModal({
      title: 'Conexão ' + (names[proto] || proto), icon: proto, size: 'wide',
      bodyHtml: protocolFieldsHtml(proto, prefill),
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn" id="cfOpenNow">' + ic('open') + '<span>Abrir agora</span></button><button type="button" class="btn accent-btn" id="cfSave">' + ic('plus') + '<span>Salvar nos acessos</span></button>',
    });
    const read = () => ({ label: $('#cfLabel').value.trim(), host: $('#cfHost').value.trim(), port: $('#cfPort').value.trim(), user: $('#cfUser').value.trim(), path: $('#cfPath').value.trim(), secure: $('#cfSecure') ? $('#cfSecure').checked : false });
    const tutBtn = $('#modalBody [data-tut]');
    if (tutBtn) tutBtn.onclick = () => openConnectionTutorial(tutBtn.dataset.tut);
    const save = async () => {
      const f = read(); if (proto !== 'cloud' && !f.host) { toast('Informe o servidor/host', 'info'); return null; }
      const uri = buildUri(proto, f);
      if (proto === 'cloud' && !uri) { toast('Informe a pasta/URI', 'info'); return null; }
      const item = await addSideItem({ label: f.label || (proto === 'cloud' ? 'Minha nuvem' : names[proto] + ' ' + f.host), icon: proto === 'cloud' ? 'cloud' : proto, kind: proto === 'cloud' ? 'cloud' : 'network', protocol: proto, target: uri, detail: f.host || uri, order: 0 });
      return item;
    };
    $('#cfOpenNow').onclick = async () => {
      const item = await save(); if (!item) return;
      closeModal(); toast('Conexão salva. Abrindo ' + item.target + '…', 'ok');
      openCustomTarget(item.id);
    };
    $('#cfSave').onclick = async () => { const item = await save(); if (!item) return; closeModal(); toast('Conexão adicionada ao painel esquerdo', 'ok'); };
  }
  function openCreateConnectionDialog(preset) {
    const options = [
      ['peer', 'Par do Wallpcore (por IP)', 'peers'], ['ftp', 'FTP', 'ftp'], ['smb', 'SMB / Windows share', 'smb'], ['webdav', 'WebDAV', 'webdav'], ['cloud', 'Nuvem / pasta de conta sincronizada', 'cloud'],
    ];
    openModal({
      title: 'Criar conexão', icon: 'plus', size: 'wide',
      bodyHtml: '<div class="field"><span>Tipo de conexão</span><div class="chips-row" id="ccTypes">' + options.map(([id, l, i]) => '<button type="button" class="btn small' + (id === (preset || 'peer') ? ' active-state' : '') + '" data-cctype="' + id + '">' + ic(i) + '<span>' + esc(l) + '</span></button>').join('') + '</div></div><div id="ccFields" style="margin-top:.5rem"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="ccOk">' + ic('check') + '<span>Criar</span></button>',
    });
    let cur = preset || 'peer';
    const renderFields = () => {
      const host = $('#ccFields');
      if (cur === 'peer') {
        host.innerHTML = '<div class="form-grid"><label class="field"><span>IP / host do outro dispositivo</span><input id="ccHost" class="input" placeholder="192.168.0.20"></label><label class="field"><span>Porta</span><input id="ccPort" class="input" type="number" value="' + ((U.netStatus && U.netStatus.port) || 47830) + '"></label><label class="field full"><span>Senha do par (opcional)</span><input id="ccPass" class="input" type="text" autocomplete="off"></label></div><div class="hint">Adiciona o par manualmente e tenta parear na hora. Use quando a descoberta automática não achar o dispositivo. <button type="button" class="btn small" data-tut="peer">' + ic('help') + '<span>Como criar? Passo a passo</span></button></div>';
      } else {
        host.innerHTML = protocolFieldsHtml(cur, {});
      }
      const tb = host.querySelector('[data-tut]');
      if (tb) tb.onclick = () => openConnectionTutorial(tb.dataset.tut);
    };
    renderFields();
    $$('[data-cctype]', $('#ccTypes')).forEach((b) => b.onclick = () => { cur = b.dataset.cctype; $$('[data-cctype]').forEach((x) => x.classList.toggle('active-state', x === b)); renderFields(); });
    $('#ccOk').onclick = async () => {
      try {
        if (cur === 'peer') {
          const host = $('#ccHost').value.trim(), port = Number($('#ccPort').value) || 0, pass = $('#ccPass').value;
          if (!host) { toast('Informe o IP/host', 'info'); return; }
          const r = await rpc('network.pair', { host, port, password: pass || undefined });
          toast(r.message || 'Pareado', 'ok');
          await rpc('network.addManual', { host, port, name: r.peer && r.peer.name, id: r.peer && r.peer.id }).catch(() => {});
          closeModal(); U.view = 'network'; U.netSelectedPeer = U.peers.find((x) => r.peer && x.id === r.peer.id) || null; renderTabs(); renderBreadcrumb(); loadNetwork();
          return;
        }
        if (cur === 'cloud') {
          const label = $('#cfLabel').value.trim() || 'Minha nuvem', target = $('#cfPath').value.trim();
          if (!target) { toast('Informe a pasta local ou URI da conta', 'info'); return; }
          await addSideItem({ label, icon: 'cloud', kind: 'cloud', protocol: 'cloud', target, detail: target, order: 0 });
          closeModal(); toast('Nuvem adicionada ao painel esquerdo', 'ok'); return;
        }
        const f = { label: $('#cfLabel').value.trim(), host: $('#cfHost').value.trim(), port: $('#cfPort').value.trim(), user: $('#cfUser').value.trim(), path: $('#cfPath').value.trim(), secure: $('#cfSecure') ? $('#cfSecure').checked : false };
        if (!f.host) { toast('Informe o servidor/host', 'info'); return; }
        const uri = buildUri(cur, f);
        await addSideItem({ label: f.label || (({ ftp: 'FTP', smb: 'SMB', webdav: 'WebDAV' }[cur]) + ' ' + f.host), icon: cur, kind: 'network', protocol: cur, target: uri, detail: f.host, order: 0 });
        closeModal(); toast('Conexão criada e adicionada ao painel esquerdo', 'ok');
      } catch (e) { toast(e.message, 'error'); }
    };
  }
  // ------------------------------------------------------------------ NUVEM (rclone + Contas online do GNOME)
  const CLOUD_PROVIDERS = {
    gdrive: { id: 'gdrive', label: 'Google Drive', icon: 'gdrive', oauth: true },
    onedrive: { id: 'onedrive', label: 'OneDrive', icon: 'onedrive', oauth: true },
    dropbox: { id: 'dropbox', label: 'Dropbox', icon: 'dropbox', oauth: true },
    nextcloud: { id: 'nextcloud', label: 'Nextcloud / ownCloud', icon: 'cloud', oauth: false },
    webdav: { id: 'webdav', label: 'WebDAV', icon: 'webdav', oauth: false },
  };
  function cloudProviderIcon(provider) {
    if (provider === 'gdrive') return 'gdrive';
    if (provider === 'onedrive') return 'onedrive';
    if (provider === 'dropbox') return 'dropbox';
    if (provider === 'webdav') return 'webdav';
    return 'cloud';
  }
  function cloudDetailText(acc) {
    if (!acc) return '';
    const parts = [];
    if (acc.email) parts.push(acc.email);
    if (acc.backend === 'goa-unsupported' || !acc.canMount) parts.push('requer configuração');
    else if (acc.mounted) parts.push('montada');
    else parts.push(acc.backend === 'goa' ? 'conta do GNOME · clique para montar' : 'clique para montar');
    return parts.join(' · ');
  }
  function cloudAccountById(id) {
    return (U.cloudAccounts || []).find((a) => a.id === id) || null;
  }
  async function refreshCloudAccounts() {
    try {
      const r = await rpc('cloud.accounts');
      U.cloudAccounts = r.accounts || [];
      U.cloudInfo = r;
    } catch (e) {
      U.cloudAccounts = [];
      U.cloudInfo = { rcloneAvailable: false, rcloneMessage: (e && e.message) || 'Não foi possível consultar as contas na nuvem.' };
    }
    renderLeft();
    return U.cloudAccounts;
  }
  function openOnlineAccounts() {
    rpc('system.launch', { program: 'gnome-control-center', args: ['online-accounts'] })
      .then((r) => { if (r && r.ok === false) toast(r.message || 'Não foi possível abrir as Contas online', 'error'); })
      .catch((e) => toast(e.message || String(e), 'error'));
  }
  async function mountCloudAccount(acc, opts) {
    if (!acc) return null;
    opts = opts || {};
    U.cloudBusy = U.cloudBusy || {};
    if (U.cloudBusy[acc.id]) return null;
    const label = acc.label || acc.providerLabel || 'Conta';
    U.cloudBusy[acc.id] = true;
    renderLeft();
    setStatusFlash('Montando ' + label + '…');
    let ok = false;
    try {
      const r = await rpc('cloud.mount', { id: acc.id });
      const path = r.path || '';
      await refreshCloudAccounts();
      if (path) {
        ok = true;
        if (!opts.silent) toast(label + ' montada', 'ok');
        await navigateTo(path);
      } else if (!opts.silent) {
        toast('Conta montada, mas a pasta não apareceu', 'error');
      }
    } catch (e) {
      if (!opts.silent) toast(e.message || String(e), 'error');
    } finally {
      delete U.cloudBusy[acc.id];
      setStatusFlash('');
      renderLeft();
    }
    return ok;
  }
  async function unmountCloudAccount(acc) {
    if (!acc) return;
    U.cloudBusy = U.cloudBusy || {};
    if (U.cloudBusy[acc.id]) return;
    const label = acc.label || acc.providerLabel || 'Conta';
    const oldPath = acc.mountPath || '';
    U.cloudBusy[acc.id] = true;
    renderLeft();
    try {
      const r = await rpc('cloud.unmount', { id: acc.id });
      await refreshCloudAccounts();
      toast(r.message || (label + ' desmontada'), 'ok');
      if (oldPath && U.view === 'files' && U.dir && (U.dir === oldPath || U.dir.indexOf(oldPath + '/') === 0)) {
        await navigateHome();
      }
    } catch (e) {
      toast(e.message || String(e), 'error');
    } finally {
      delete U.cloudBusy[acc.id];
      renderLeft();
    }
  }
  function removeCloudAccountDialog(acc) {
    if (!acc) return;
    confirmDialog('Remover conta da nuvem',
      'Remover <strong>' + esc(acc.label || acc.providerLabel || 'conta') + '</strong> do Wallpcore Manager? A conta será desconectada do rclone' +
      ' (a configuração dela em ~/.config/rclone/rclone.conf será removida). Se estiver montada, será desmontada antes. Os arquivos no provedor não são apagados.',
      'Remover', async () => {
        const r = await rpc('cloud.remove', { id: acc.id });
        await refreshCloudAccounts();
        toast(r.message || 'Conta removida', 'ok');
        if (acc.mountPath && U.view === 'files' && U.dir && (U.dir === acc.mountPath || U.dir.indexOf(acc.mountPath + '/') === 0)) {
          await navigateHome();
        }
      }, true);
  }
  function cloudUnsupportedDialog(acc) {
    if (!acc) return;
    const label = acc.label || acc.providerLabel || 'Conta online';
    const provider = CLOUD_PROVIDERS[acc.provider];
    const note = acc.note || 'Esta conta não expõe arquivos pelo gvfs.';
    const connectLabel = acc.provider === 'gdrive' ? 'Conectar pelo Google Drive (rclone)…' : 'Adicionar conta na nuvem…';
    openModal({
      title: 'Nuvem · ' + label, icon: cloudProviderIcon(acc.provider), size: 'narrow',
      bodyHtml: '<p style="font-size:.92rem;line-height:1.5">' + esc(note) + '</p>' +
        (acc.email ? '<div class="hint">Conta: ' + esc(acc.email) + '</div>' : '') +
        (acc.provider === 'gdrive' ? '<div class="hint">Ao conectar pelo Google Drive no Wallpcore Manager, o app abre a página de autorização do Google no navegador e monta seus arquivos diretamente na seção Nuvem.</div>' : ''),
      footHtml: (provider ? '<button type="button" class="btn accent-btn" id="cuConnect">' + ic('plus') + '<span>' + esc(connectLabel) + '</span></button>' : '') +
        '<button type="button" class="btn" id="cuAccounts">' + ic('cloud') + '<span>Contas online</span></button>' +
        '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
    });
    const addBtn = $('#cuConnect');
    if (addBtn) addBtn.onclick = () => { closeModal(); openCloudAddDialog(provider ? acc.provider : undefined); };
    const accBtn = $('#cuAccounts');
    if (accBtn) accBtn.onclick = openOnlineAccounts;
  }
  function openCloudAddDialog(preset) {
    const info = U.cloudInfo || {};
    const avail = info.rcloneAvailable !== false;
    if (preset && CLOUD_PROVIDERS[preset] && avail) {
      const p = CLOUD_PROVIDERS[preset];
      if (p.oauth) openCloudOAuthDialog(p.id); else openCloudWebdavDialog(p.id);
      return;
    }
    const buttons = Object.values(CLOUD_PROVIDERS).map((p) =>
      '<button type="button" class="btn cloud-provider-btn" data-cloud-pick="' + p.id + '"' + (avail ? '' : ' disabled') + '>' +
      ic(p.icon) + '<span>' + esc(p.label) + '</span></button>').join('');
    openModal({
      title: 'Adicionar conta na nuvem', icon: 'cloud', size: 'narrow',
      bodyHtml: '<p style="font-size:.9rem;line-height:1.45">Escolha o serviço para conectar. Google Drive, OneDrive e Dropbox abrem a autorização no navegador; Nextcloud e WebDAV usam o endereço e a senha do servidor.</p>' +
        '<div class="cloud-provider-grid">' + buttons + '</div>' +
        (avail ? '' : '<div class="cloud-warn">' + ic('info') + '<span>' + esc(info.rcloneMessage || 'O componente rclone não está disponível neste sistema.') + '</span></div>') +
        '<div class="hint">Contas configuradas em <strong>Contas online do GNOME</strong> também aparecem na seção Nuvem. ' +
        '<button type="button" class="btn small ghost-btn" id="caOnline">' + ic('cloud') + '<span>Gerenciar Contas online</span></button></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
    });
    $$('[data-cloud-pick]', $('#modalBody')).forEach((b) => {
      b.onclick = () => {
        const p = CLOUD_PROVIDERS[b.dataset.cloudPick];
        if (!p) return;
        if (p.oauth) openCloudOAuthDialog(p.id); else openCloudWebdavDialog(p.id);
      };
    });
    const co = $('#caOnline');
    if (co) co.onclick = openOnlineAccounts;
  }
  function openCloudOAuthDialog(providerId) {
    const p = CLOUD_PROVIDERS[providerId];
    if (!p || !p.oauth) return;
    let session = null;
    let oauth = null;
    let done = false;
    let closed = false;
    let pollTimer = null;
    const stopPolling = () => { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } };
    const sharedOnClose = () => {
      closed = true;
      stopPolling();
      if (oauth && !done) {
        const id = oauth.id;
        rpc('cloud.oauthCancel', { id }).catch(() => {});
      }
      oauth = null;
      U.cloudOauth = null;
    };
    const renderError = (message) => {
      done = true;
      stopPolling();
      oauth = null;
      U.cloudOauth = null;
      openModal({
        title: 'Conectar ' + p.label, icon: p.icon, size: 'narrow',
        bodyHtml: '<div class="cloud-warn">' + ic('info') + '<span>' + esc(message || 'Não foi possível concluir a conexão.') + '</span></div>' +
          '<div class="hint">Você pode tentar novamente. Se o problema persistir, verifique sua conexão com a internet e se o navegador conseguiu abrir a página de autorização.</div>',
        footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>' +
          '<button type="button" class="btn accent-btn" id="coRetry">' + ic('refresh') + '<span>Tentar novamente</span></button>',
        onClose: () => { stopPolling(); U.cloudOauth = null; },
      });
      const retry = $('#coRetry');
      if (retry) retry.onclick = () => { closeModal(); openCloudOAuthDialog(p.id); };
    };
    const renderWaiting = () => {
      const s = session || {};
      const linkHtml = s.authUrl
        ? '<div class="cloud-auth-box"><div class="hint">Link de autorização:</div><div class="cloud-auth-url">' + esc(s.authUrl) + '</div>' +
          '<div class="chips-row"><button type="button" class="btn accent-btn" id="coOpen">' + ic('open') + '<span>Abrir no navegador</span></button>' +
          '<button type="button" class="btn" id="coCopy">' + ic('copy') + '<span>Copiar link</span></button></div></div>'
        : '<div class="cloud-waiting">' + ic('refresh') + '<span>Preparando o link de autorização…</span></div>';
      const browserNote = s.browserOpened
        ? '<div class="hint">' + ic('check') + ' O navegador foi aberto automaticamente. Se a página não aparecer, use o link acima.</div>'
        : '';
      openModal({
        title: 'Conectar ' + p.label, icon: p.icon, size: 'narrow',
        bodyHtml: '<div class="cloud-waiting">' + ic('sync') + '<span>' + esc(s.message || 'Aguardando autorização no navegador…') + '</span></div>' +
          linkHtml + browserNote +
          '<div class="hint">Conclua o login na página do ' + esc(p.label) + '. Não feche esta janela: a conta será adicionada e aberta automaticamente assim que a autorização terminar.</div>',
        footHtml: '<button type="button" class="btn ghost-btn" id="coCancel">Cancelar conexão</button>',
        onClose: sharedOnClose,
      });
      const cancelB = $('#coCancel');
      if (cancelB) cancelB.onclick = closeModal;
      const openB = $('#coOpen');
      if (openB) openB.onclick = () => {
        if (!session || !session.id) return;
        rpc('cloud.oauthOpen', { id: session.id }).then(() => toast('Link aberto no navegador', 'info')).catch((e) => toast(e.message || String(e), 'error'));
      };
      const copyB = $('#coCopy');
      if (copyB) copyB.onclick = () => copyText((session && session.authUrl) || '');
    };
    const poll = async () => {
      if (!oauth || done || closed) return;
      const id = oauth.id;
      try {
        const r = await rpc('cloud.oauthStatus', { id });
        if (!oauth || done || closed || oauth.id !== id) return;
        session = r.session || {};
        if (session.status === 'success') {
          done = true;
          stopPolling();
          const accountId = session.accountId || ('rclone:' + session.remote);
          const label = session.label || p.label;
          oauth = null;
          U.cloudOauth = null;
          closeModal();
          toast('Conta conectada: ' + label, 'ok');
          const accounts = await refreshCloudAccounts();
          const acc = accounts.find((a) => a.id === accountId);
          if (acc) await mountCloudAccount(acc);
          else toast('Conta adicionada, mas não foi encontrada na lista; use Atualizar', 'info');
          return;
        }
        if (session.status === 'error') {
          done = true;
          stopPolling();
          oauth = null;
          U.cloudOauth = null;
          renderError(session.message || 'A autorização falhou');
          return;
        }
        if (session.status === 'cancelled') {
          done = true;
          stopPolling();
          oauth = null;
          U.cloudOauth = null;
          closeModal();
          toast('Conexão cancelada', 'info');
          return;
        }
        if (session.authUrl && oauth.shownUrl !== session.authUrl) {
          oauth.shownUrl = session.authUrl;
          renderWaiting();
        }
        pollTimer = setTimeout(poll, 700);
      } catch (e) {
        if (!oauth || done || closed) return;
        done = true;
        stopPolling();
        oauth = null;
        U.cloudOauth = null;
        renderError(e.message || String(e));
      }
    };
    const renderForm = () => {
      openModal({
        title: 'Conectar ' + p.label, icon: p.icon, size: 'narrow',
        bodyHtml: '<p style="font-size:.9rem;line-height:1.45">O Wallpcore Manager abrirá a página de autorização do <strong>' + esc(p.label) + '</strong> no seu navegador padrão. Conclua o login lá; o app detecta a autorização e monta seus arquivos automaticamente.</p>' +
          '<label class="field"><span>Nome da conta (opcional)</span><input id="coLabel" class="input" maxlength="80" placeholder="' + esc(p.label) + '"></label>' +
          '<div class="hint">A autorização usa o rclone local e fica salva em ~/.config/rclone/rclone.conf. O Wallpcore Manager não vê nem guarda sua senha.</div>',
        footHtml: '<button type="button" class="btn ghost-btn" id="coCancel">Cancelar</button>' +
          '<button type="button" class="btn accent-btn" id="coStart">' + ic('link') + '<span>Conectar</span></button>',
        onClose: sharedOnClose,
      });
      const cancelB = $('#coCancel');
      if (cancelB) cancelB.onclick = closeModal;
      const startBtn = $('#coStart');
      if (startBtn) startBtn.onclick = async () => {
        const label = ($('#coLabel') && $('#coLabel').value.trim()) || '';
        startBtn.disabled = true;
        session = { message: 'Iniciando autorização…', authUrl: '', browserOpened: false };
        renderWaiting();
        try {
          const r = await rpc('cloud.oauthStart', { provider: p.id, label });
          session = r.session || session;
          if (closed) {
            if (session && session.id) rpc('cloud.oauthCancel', { id: session.id }).catch(() => {});
            return;
          }
          oauth = { id: session.id, provider: p.id, shownUrl: '' };
          U.cloudOauth = oauth;
          renderWaiting();
          pollTimer = setTimeout(poll, 500);
        } catch (e) {
          if (closed) return;
          renderError(e.message || String(e));
        }
      };
    };
    renderForm();
  }
  function openCloudWebdavDialog(providerId) {
    const p = CLOUD_PROVIDERS[providerId];
    if (!p || p.oauth) return;
    const isNc = p.id === 'nextcloud';
    let submitting = false;
    openModal({
      title: isNc ? 'Conectar Nextcloud / ownCloud' : 'Conectar WebDAV', icon: p.icon, size: 'narrow',
      bodyHtml: '<div class="form-grid">' +
        '<label class="field full"><span>Nome da conta (opcional)</span><input id="cwLabel" class="input" maxlength="80" placeholder="' + (isNc ? 'Meu Nextcloud' : 'Meu WebDAV') + '"></label>' +
        '<label class="field full"><span>' + (isNc ? 'URL do servidor Nextcloud/ownCloud' : 'URL do WebDAV') + '</span><input id="cwUrl" class="input" placeholder="' + (isNc ? 'https://nuvem.exemplo.com' : 'https://exemplo.com/remote.php/webdav/') + '"></label>' +
        '<label class="field"><span>Usuário' + (isNc ? '' : ' (opcional)') + '</span><input id="cwUser" class="input" autocomplete="username" placeholder="' + (isNc ? 'seu-usuario' : 'usuario') + '"></label>' +
        '<label class="field"><span>Senha' + (isNc ? '' : ' (opcional)') + '</span><input id="cwPass" class="input" type="password" autocomplete="current-password"></label>' +
        '</div>' +
        '<div class="hint">' + (isNc
          ? 'Digite só o endereço base (ex.: https://nuvem.exemplo.com). O app completa o caminho WebDAV do Nextcloud (/remote.php/dav/files/usuário/) automaticamente. Se a verificação em duas etapas estiver ativa, use uma senha de aplicativo.'
          : 'Informe a URL completa do WebDAV (ex.: https://exemplo.com/remote.php/webdav/). Usuário e senha são opcionais em servidores públicos.') + '</div>' +
        '<div class="cloud-warn" id="cwError" hidden>' + ic('info') + '<span></span></div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="cwCancel">Cancelar</button>' +
        '<button type="button" class="btn accent-btn" id="cwOk">' + ic('check') + '<span>Adicionar e abrir</span></button>',
    });
    const cancelB = $('#cwCancel');
    if (cancelB) cancelB.onclick = closeModal;
    const okBtn = $('#cwOk');
    if (okBtn) okBtn.onclick = async () => {
      if (submitting) return;
      const label = ($('#cwLabel') && $('#cwLabel').value.trim()) || '';
      const url = ($('#cwUrl') && $('#cwUrl').value.trim()) || '';
      const user = ($('#cwUser') && $('#cwUser').value.trim()) || '';
      const pass = ($('#cwPass') && $('#cwPass').value) || '';
      const errBox = $('#cwError');
      const errMsg = errBox ? errBox.querySelector('span') : null;
      const showErr = (msg) => {
        if (errBox && errMsg) { errMsg.textContent = msg; errBox.hidden = false; }
      };
      if (!url) { showErr('Informe a URL do servidor.'); return; }
      let parsed = null;
      try { parsed = new URL(url); } catch (_) { parsed = null; }
      if (!parsed || !/^https?:$/.test(parsed.protocol)) { showErr('URL inválida. Use um endereço http:// ou https://.'); return; }
      if (isNc && !user) { showErr('Informe o usuário do Nextcloud/ownCloud.'); return; }
      submitting = true;
      okBtn.disabled = true;
      if (errBox) errBox.hidden = true;
      const origHtml = okBtn.innerHTML;
      okBtn.innerHTML = ic('sync') + '<span>Conectando…</span>';
      try {
        const r = await rpc('cloud.addWebdav', { label, url, user, pass, vendor: isNc ? 'nextcloud' : 'other' });
        await refreshCloudAccounts();
        if ($('#modalBackdrop') && !$('#modalBackdrop').hidden) closeModal();
        toast('Conta adicionada: ' + ((r.account && r.account.label) || label || p.label), 'ok');
        const acc = r.account ? ((U.cloudAccounts || []).find((a) => a.id === r.account.id) || r.account) : null;
        if (acc) await mountCloudAccount(acc);
      } catch (e) {
        submitting = false;
        okBtn.disabled = false;
        okBtn.innerHTML = origHtml;
        showErr(e.message || String(e));
      }
    };
  }
  async function openCustomTarget(sideId) {
    const item = (U.settings.leftItems || []).find((x) => x.id === sideId);
    if (!item) return;
    const target = item.target || '';
    if (item.protocol === 'cloud' && target.startsWith('/')) {
      try { await rpc('dir.list', { path: target }); await navigateTo(target); return; } catch (_) { /* tenta abrir pelo sistema */ }
    }
    try {
      const r = await rpc('file.open', { path: target });
      if (r && r.ok === false) throw new Error(r.message || 'falha');
      toast('Abrindo ' + target + '…', 'info');
    } catch (e) { toast('Não foi possível abrir ' + item.label + ': ' + (e.message || ''), 'error'); }
  }
  function openCustomTargetDialog(item) {
    openModal({
      title: 'Editar conexão', icon: item.icon || 'link', size: 'narrow',
      bodyHtml: '<div class="field"><span>Rótulo</span><input id="ctLabel" class="input" value="' + esc(item.label) + '"></div><div class="field"><span>Destino (URI ou pasta)</span><input id="ctTarget" class="input" value="' + esc(item.target) + '"></div><div class="hint">Para renomear o ícone, use "Renomear ícone/rótulo…" no menu de contexto.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="ctOk">Salvar</button>',
    });
    $('#ctOk').onclick = async () => {
      const list = (U.settings.leftItems || []).map((x) => x.id === item.id ? Object.assign({}, x, { label: $('#ctLabel').value.trim() || x.label, target: $('#ctTarget').value.trim() || x.target }) : x);
      await patchSettings({ leftItems: list }); await loadLeftData(); closeModal(); toast('Conexão atualizada', 'ok');
    };
  }
  async function removeSideItem(id) {
    const list = (U.settings.leftItems || []).filter((x) => x.id !== id);
    await patchSettings({ leftItems: list }); await loadLeftData(); toast('Conexão removida', 'ok');
  }

  // ------------------------------------------------------------------ TEMPLATES / BACKUP
  function downloadText(filename, text) {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function exportTemplateDialog() {
    try {
      const r = await rpc('template.export');
      openModal({
        title: 'Exportar template / backup', icon: 'export', size: 'wide',
        bodyHtml: '<div class="hint">' + ic('check') + ' ' + esc(r.message || 'Template gerado') + (r.path ? '<br>Arquivo salvo em: <code>' + esc(r.path) + '</code>' : '') + '</div>' +
          '<div class="field"><span>Conteúdo do template (preferências, ícones, atalhos e configurações de rede)</span><textarea id="tplText" class="input" rows="14" readonly>' + esc(r.text || '') + '</textarea></div>',
        footHtml: '<button type="button" class="btn ghost-btn" id="tplCopy">' + ic('copy') + '<span>Copiar</span></button><button type="button" class="btn" id="tplDownload">' + ic('download') + '<span>Baixar .json</span></button><button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
      });
      $('#tplCopy').onclick = () => copyText(r.text || '');
      $('#tplDownload').onclick = () => downloadText('wallpcore-template.json', r.text || JSON.stringify(r.template, null, 2));
    } catch (e) { toast(e.message, 'error'); }
  }
  function importTemplateDialog() {
    openModal({
      title: 'Importar template / backup', icon: 'import', size: 'wide',
      bodyHtml: '<div class="hint">Cole o conteúdo de um template exportado pelo Wallpcore Manager (ou escolha o arquivo .json). As preferências atuais serão substituídas.</div>' +
        '<div class="field"><span>Arquivo do template</span><input type="file" id="tplFile" accept=".json,application/json"></div>' +
        '<div class="field"><span>Ou cole o JSON aqui</span><textarea id="tplImportText" class="input" rows="12" placeholder=\'{"meta":{"kind":"wallpcore-template",...},"settings":{...}}\'></textarea></div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="tplImportOk">' + ic('import') + '<span>Importar</span></button>',
    });
    $('#tplFile').onchange = (e) => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      const rd = new FileReader(); rd.onload = () => { $('#tplImportText').value = String(rd.result || ''); }; rd.readAsText(f);
    };
    $('#tplImportOk').onclick = async () => {
      const text = $('#tplImportText').value.trim(); if (!text) { toast('Escolha um arquivo ou cole o JSON do template', 'info'); return; }
      try {
        const r = await rpc('template.import', { text });
        U.settings = r.settings; if (U.app) U.app.settings = r.settings;
        // espelha preferências de slideshow/volume
        const ss = r.settings.slideshow || {};
        U.slideshow.mode = ss.mode === 'all' ? 'auto' : (ss.mode || 'auto');
        if (ss.interval) U.slideshow.interval = ss.interval;
        applyVisualSettings(); renderChrome(); await loadLeftData(); await reloadCurrent(true);
        closeModal(); toast(r.message || 'Template importado', 'ok');
      } catch (e) { toast(e.message, 'error'); }
    };
  }

  // ------------------------------------------------------------------ ATALHOS (janela dedicada)
  let capturingShortcut = null;
  function eventCombo(ev) {
    const parts = [];
    if (ev.ctrlKey) parts.push('Ctrl');
    if (ev.altKey) parts.push('Alt');
    if (ev.shiftKey) parts.push('Shift');
    let k = ev.key;
    if (k === 'Control' || k === 'Alt' || k === 'Shift' || k === 'Meta') return '';
    if (k === ' ') k = 'Space';
    else if (k === 'Escape') k = 'Esc';
    else if (k === 'ArrowUp') k = 'Up'; else if (k === 'ArrowDown') k = 'Down'; else if (k === 'ArrowLeft') k = 'Left'; else if (k === 'ArrowRight') k = 'Right';
    else if (k === 'Delete') k = 'Delete'; else if (k === 'Backspace') k = 'Backspace';
    else if (k.length === 1) k = k.toUpperCase();
    if (parts.length === 1 && parts[0] === 'Shift' && k !== 'Delete' && k.length === 1) return ''; // Shift+letra não é usado
    parts.push(k);
    return parts.join('+');
  }
  function openShortcutsWindow() {
    capturingShortcut = null;
    const list = (U.settings.shortcuts || []).slice();
    openModal({
      title: 'Atalhos de teclado', icon: 'keyboard', size: 'wide',
      bodyHtml: '<div class="hint">Clique em um atalho e pressione a nova combinação de teclas. Use Ctrl, Alt e Shift junto com letras, F1–F12, Delete, Enter, Espaço etc. Esc cancela a captura.</div>' +
        '<table class="table" id="shortcutsTable"><thead><tr><th>Descrição</th><th>Ação</th><th style="width:11rem">Atalho</th><th></th></tr></thead><tbody>' +
        list.map((s, i) => '<tr><td>' + esc(s.label) + '</td><td><code class="hint">' + esc(s.action) + '</code></td><td><button type="button" class="kbd" data-scap="' + i + '">' + esc(s.keys || '—') + '</button></td><td><button type="button" class="mini-btn" data-screset="' + i + '" title="Limpar atalho">' + ic('close') + '</button></td></tr>').join('') +
        '</tbody></table>',
      footHtml: '<button type="button" class="btn ghost-btn" id="scDefaults">' + ic('refresh') + '<span>Restaurar padrões</span></button><button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
      onClose: () => { capturingShortcut = null; },
    });
    const table = $('#shortcutsTable');
    const persist = async (shortcuts) => {
      const saved = await rpc('shortcuts.save', { shortcuts });
      U.settings.shortcuts = saved; renderMenus(); renderContent();
    };
    table.addEventListener('click', async (e) => {
      const cap = e.target.closest('[data-scap]');
      if (cap) {
        $$('.kbd.capturing', table).forEach((x) => x.classList.remove('capturing'));
        cap.classList.add('capturing'); cap.textContent = 'Pressione as teclas…';
        capturingShortcut = { index: Number(cap.dataset.scap), btn: cap };
        return;
      }
      const rst = e.target.closest('[data-screset]');
      if (rst) {
        const i = Number(rst.dataset.screset);
        const shortcuts = U.settings.shortcuts.map((s, idx) => idx === i ? Object.assign({}, s, { keys: '' }) : s);
        try { await persist(shortcuts); rst.closest('tr').querySelector('.kbd').textContent = '—'; toast('Atalho removido', 'ok'); } catch (err) { toast(err.message, 'error'); }
      }
    });
    $('#scDefaults').onclick = async () => {
      try {
        const r = await rpc('settings.get');
        // pede ao backend para restaurar apenas os atalhos padrão: usa reset via patch não é possível; então reenvia a lista padrão definida aqui
        const defaults = [
          ['left', 'Mostrar/ocultar painel esquerdo', 'Alt+F', 'toggle-left'], ['right', 'Mostrar/ocultar painel direito', 'Alt+Y', 'toggle-right'],
          ['menu', 'Mostrar/ocultar menu superior', 'Alt+M', 'toggle-menu'], ['fullscreen', 'Tela cheia', 'F11', 'fullscreen'],
          ['search', 'Pesquisar arquivos', 'Ctrl+F', 'focus-search'], ['refresh', 'Atualizar pasta', 'F5', 'refresh'],
          ['trash', 'Mover para a lixeira', 'Delete', 'trash'], ['delete', 'Excluir permanentemente', 'Shift+Delete', 'delete-permanent'],
          ['copy', 'Copiar', 'Ctrl+C', 'copy'], ['cut', 'Recortar', 'Ctrl+X', 'cut'], ['paste', 'Colar', 'Ctrl+V', 'paste'],
          ['duplicate', 'Duplicar', 'Ctrl+D', 'duplicate'], ['apply', 'Aplicar wallpaper', 'Enter', 'apply'], ['shortcuts', 'Janela de atalhos', 'Ctrl+Shift+K', 'shortcuts-window'],
        ];
        const shortcuts = U.settings.shortcuts.map((s) => { const d = defaults.find((x) => x[0] === s.id); return d ? Object.assign({}, s, { keys: d[2] }) : s; });
        await persist(shortcuts); closeModal(); openShortcutsWindow(); toast('Atalhos padrão restaurados', 'ok');
      } catch (err) { toast(err.message, 'error'); }
    };
  }
  function handleShortcutCapture(ev) {
    if (!capturingShortcut) return false;
    ev.preventDefault(); ev.stopPropagation();
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(ev.key)) return true;
    const btn = capturingShortcut.btn;
    if (ev.key === 'Escape') { capturingShortcut = null; btn.classList.remove('capturing'); btn.textContent = (U.settings.shortcuts[capturingIndexSafe(btn)] || {}).keys || '—'; return true; }
    const combo = eventCombo(ev);
    if (!combo) return true;
    const i = capturingShortcut.index; capturingShortcut = null;
    btn.classList.remove('capturing'); btn.textContent = combo;
    const shortcuts = U.settings.shortcuts.map((s, idx) => idx === i ? Object.assign({}, s, { keys: combo }) : s);
    rpc('shortcuts.save', { shortcuts }).then((saved) => { U.settings.shortcuts = saved; renderMenus(); toast('Atalho salvo: ' + combo, 'ok'); }).catch((e) => toast(e.message, 'error'));
    return true;
  }
  function capturingIndexSafe(btn) { return Number(btn.dataset.scap); }

  // ------------------------------------------------------------------ ATUALIZAÇÕES
  const UPDATE_UP_TO_DATE = 'Seu Wallpcore Manager já está na última versão';
  const UPDATE_INTERVALS = [1, 7, 30];
  function updateIntervalLabel(days) { return days === 7 ? '7 dias' : days === 30 ? '30 dias' : '1 dia'; }
  function updateIntervalLong(days) { return days === 7 ? 'a cada 7 dias' : days === 30 ? 'a cada 30 dias' : 'a cada 24 horas'; }
  function updatePrefs() {
    const st = U.settings || {};
    const n = Number(st.updateIntervalDays);
    return {
      intervalDays: UPDATE_INTERVALS.includes(n) ? n : 1,
      paused: !!st.updatePaused,
      disabled: !!st.updateDisabled,
      lastCheck: Number(st.updateLastCheck) || 0,
    };
  }
  function updatePrefsLabel(p) {
    p = p || updatePrefs();
    if (p.disabled) return 'Não atualizar (verificações automáticas desativadas)';
    if (p.paused) return 'Atualizações pausadas';
    return 'Automáticas: ' + updateIntervalLong(p.intervalDays);
  }
  function renderUpdateButton() {
    const btn = $('#updateBtn');
    if (!btn) return;
    const res = U.update && U.update.result;
    const hasUpdate = !!(res && res.hasUpdate);
    const checking = !!(U.update && U.update.checking);
    btn.innerHTML = ic('download') + (hasUpdate ? '<span class="update-dot" aria-hidden="true"></span>' : '');
    btn.classList.toggle('has-update', hasUpdate);
    btn.classList.toggle('is-busy', checking);
    let tip = 'Atualizações';
    if (checking) tip = 'Verificando atualizações…';
    else if (hasUpdate) tip = 'Nova versão disponível: ' + ((res.latestName || res.latestTag) || '') + ' — clique para opções';
    else if (res && res.upToDate) tip = UPDATE_UP_TO_DATE;
    else tip += ' · ' + updatePrefsLabel();
    btn.title = tip;
  }
  function isUpdatesDialogOpen() { return !!document.getElementById('updDialogBody'); }
  async function patchUpdatePrefs(patch, okMsg) {
    const updated = await patchSettings(patch, { silent: true });
    renderUpdateButton();
    if (okMsg) toast(okMsg, 'info');
    return updated;
  }
  async function fetchUpdateCheck(force, opts) {
    opts = opts || {};
    if (U.update.checking) {
      if (opts.openDialog) openUpdatesDialog();
      return null;
    }
    U.update.checking = true;
    U.update.error = '';
    renderUpdateButton();
    if (opts.openDialog || isUpdatesDialogOpen()) openUpdatesDialog();
    try {
      const res = await rpc('update.check', { force: !!force });
      if (res && res.skipped) return res;
      U.update.result = res;
      if (res && res.checkedAt && U.settings) U.settings.updateLastCheck = res.checkedAt;
      if (opts.notify) {
        if (res && res.hasUpdate) toast('Nova versão disponível: ' + (res.latestName || res.latestTag || ''), 'info');
        else toast((res && res.message) || UPDATE_UP_TO_DATE, 'ok');
      }
      return res;
    } catch (e) {
      U.update.error = e.message || String(e);
      U.update.result = null;
      if (opts.notify && !opts.quietErrors) toast('Não foi possível verificar atualizações: ' + U.update.error, 'error');
      return null;
    } finally {
      U.update.checking = false;
      renderUpdateButton();
      if (isUpdatesDialogOpen()) openUpdatesDialog();
    }
  }
  function manualCheckUpdates() {
    return fetchUpdateCheck(true, { notify: true, openDialog: true });
  }
  function autoCheckUpdates() {
    return fetchUpdateCheck(false, { notify: true, quietErrors: true });
  }
  async function setUpdateInterval(days) {
    const n = UPDATE_INTERVALS.includes(Number(days)) ? Number(days) : 1;
    try {
      await patchUpdatePrefs({ updateIntervalDays: n, updatePaused: false, updateDisabled: false }, 'Intervalo de atualizações: ' + updateIntervalLabel(n) + ' (' + updateIntervalLong(n) + ')');
      if (isUpdatesDialogOpen()) openUpdatesDialog();
      autoCheckUpdates();
    } catch (e) { toast(e.message || String(e), 'error'); }
  }
  async function setUpdatePaused(paused) {
    try {
      const patch = { updatePaused: !!paused };
      if (paused) patch.updateDisabled = false;
      await patchUpdatePrefs(patch, paused ? 'Atualizações pausadas' : 'Atualizações retomadas');
      if (isUpdatesDialogOpen()) openUpdatesDialog();
      if (!paused) autoCheckUpdates();
    } catch (e) { toast(e.message || String(e), 'error'); }
  }
  async function setUpdateDisabled(disabled) {
    try {
      const patch = { updateDisabled: !!disabled };
      if (disabled) patch.updatePaused = false;
      await patchUpdatePrefs(patch, disabled ? 'Atualizações automáticas desativadas' : 'Atualizações automáticas reativadas');
      if (isUpdatesDialogOpen()) openUpdatesDialog();
      if (!disabled) autoCheckUpdates();
    } catch (e) { toast(e.message || String(e), 'error'); }
  }
  function updateMenuItems() {
    const p = updatePrefs();
    const res = U.update.result;
    const busy = !!U.update.checking;
    const items = [
      { header: 'Atualizações · V' + ((U.app && U.app.version) || '1.4.0') },
    ];
    if (res && res.hasUpdate) items.push({ label: 'Nova versão: ' + (res.latestName || res.latestTag), icon: 'download', disabled: true });
    else if (res && res.upToDate) items.push({ label: UPDATE_UP_TO_DATE, icon: 'check', disabled: true });
    else if (U.update.error) items.push({ label: 'Última verificação falhou', icon: 'info', disabled: true });
    else items.push({ label: updatePrefsLabel(p), icon: 'clock', disabled: true });
    items.push(
      { label: busy ? 'Verificando atualizações…' : 'Verificar atualizações agora', icon: 'refresh', disabled: busy, action: manualCheckUpdates },
      { label: 'Baixar e atualizar depois', icon: 'download', action: startUpdateDownloadFlow },
      { separator: true },
      {
        label: 'Intervalo de atualizações (' + updateIntervalLabel(p.intervalDays) + ')',
        icon: 'clock',
        children: UPDATE_INTERVALS.map((n) => ({
          label: updateIntervalLabel(n),
          icon: 'clock',
          checked: p.intervalDays === n,
          action: () => setUpdateInterval(n),
        })),
      },
      { label: 'Pausar Atualizações', icon: 'pause', checked: p.paused, action: () => setUpdatePaused(!p.paused) },
      { label: 'Não atualizar', icon: 'close', checked: p.disabled, action: () => setUpdateDisabled(!p.disabled) },
    );
    return items;
  }
  function openUpdatesDialog() {
    const app = U.app || {};
    const p = updatePrefs();
    const res = U.update.result;
    const checking = !!U.update.checking;
    let statusHtml = '';
    if (checking) {
      statusHtml = '<div class="upd-status checking"><span class="upd-spin">' + ic('refresh') + '</span><div><strong>Verificando atualizações…</strong><div class="hint">Consultando github.com/Solmus/Wallpcore-Manager</div></div></div>';
    } else if (U.update.error && !res) {
      statusHtml = '<div class="upd-status error">' + ic('info') + '<div><strong>Não foi possível verificar atualizações</strong><div class="hint">' + esc(U.update.error) + '</div></div></div>';
    } else if (!res) {
      statusHtml = '<div class="upd-status">' + ic('info') + '<div><strong>Verificação automática: ' + esc(updatePrefsLabel(p)) + '</strong><div class="hint">Clique em "Verificar agora" para consultar a release mais recente no GitHub.</div></div></div>';
    } else if (res.hasUpdate) {
      const asset = res.asset;
      statusHtml = '<div class="upd-status has-update">' + ic('download') + '<div><strong>Nova versão disponível: ' + esc(res.latestName || res.latestTag || '') + '</strong>' +
        '<div class="hint">Versão ' + esc(res.latestVersion || '') + (res.publishedAt ? ' · publicada em ' + esc(String(res.publishedAt).slice(0, 10)) : '') +
        (asset ? ' · pacote ' + esc(asset.name) + ' (' + humanSize(asset.size || 0) + ')' : ' · sem pacote compatível nesta release') + '</div></div></div>' +
        (res.notes ? '<div class="upd-notes" tabindex="0">' + esc(res.notes) + '</div>' : '') +
        (res.htmlUrl ? '<div><button type="button" class="btn small ghost-btn" id="updOpenRelease">' + ic('open') + '<span>Ver release no GitHub</span></button></div>' : '');
    } else {
      statusHtml = '<div class="upd-status ok">' + ic('check') + '<div><strong>' + UPDATE_UP_TO_DATE + '</strong><div class="hint">Versão instalada ' + esc(app.version || '1.4.0') + (res.latestTag ? ' · última release ' + esc(res.latestTag) : '') + '</div></div></div>';
    }
    const intervalOpts = UPDATE_INTERVALS.map((n) => '<option value="' + n + '"' + (p.intervalDays === n ? ' selected' : '') + '>' + updateIntervalLabel(n) + (n === 1 ? ' (a cada 24 h)' : '') + '</option>').join('');
    const lastCheck = p.lastCheck ? 'Última verificação: ' + esc(new Date(p.lastCheck * 1000).toLocaleString('pt-BR')) : 'Ainda não verificado';
    const bodyHtml = '<div id="updDialogBody" class="update-dialog">' +
      '<div class="upd-current"><img src="/logo.svg" alt="" onerror="this.style.display=\'none\'"><div><strong>' + esc(app.name || 'Wallpcore Manager V1.4') + '</strong><div class="hint">Versão instalada: ' + esc(app.version || '1.4.0') + '</div></div></div>' +
      statusHtml +
      '<div class="upd-prefs">' +
        '<label class="field" for="updInterval"><span>Intervalo de atualizações</span><select id="updInterval" class="input">' + intervalOpts + '</select></label>' +
        '<label class="upd-check"><input type="checkbox" id="updPaused"' + (p.paused ? ' checked' : '') + '><span><strong>Pausar Atualizações</strong><span class="hint">Suspende temporariamente as verificações automáticas; você ainda pode verificar manualmente.</span></span></label>' +
        '<label class="upd-check"><input type="checkbox" id="updDisabled"' + (p.disabled ? ' checked' : '') + '><span><strong>Não atualizar</strong><span class="hint">Desativa as verificações automáticas de atualizações.</span></span></label>' +
        '<div class="hint">' + ic('clock') + ' ' + esc(updatePrefsLabel(p)) + ' · ' + lastCheck + '. O intervalo escolhido controla sozinho a verificação automática no GitHub (1 dia = a cada 24 h).</div>' +
      '</div>' +
    '</div>';
    const footHtml = '<button type="button" class="btn ghost-btn" id="updDialogCheck"' + (checking ? ' disabled' : '') + '>' + ic('refresh') + '<span>' + (checking ? 'Verificando…' : 'Verificar agora') + '</span></button>' +
      (res && res.hasUpdate && res.asset && !checking ? '<button type="button" class="btn accent-btn" id="updDialogDownload">' + ic('download') + '<span>Baixar e atualizar depois</span></button>' : '') +
      '<button type="button" class="btn ghost-btn" id="updDialogClose">Fechar</button>';
    openModal({ title: 'Atualizações', icon: 'download', size: 'update', bodyHtml, footHtml });
    const iv = $('#updInterval'); if (iv) iv.onchange = () => setUpdateInterval(Number(iv.value));
    const pu = $('#updPaused'); if (pu) pu.onchange = () => setUpdatePaused(pu.checked);
    const di = $('#updDisabled'); if (di) di.onchange = () => setUpdateDisabled(di.checked);
    const ck = $('#updDialogCheck'); if (ck) ck.onclick = manualCheckUpdates;
    const dl = $('#updDialogDownload'); if (dl) dl.onclick = startUpdateDownloadFlow;
    const cl = $('#updDialogClose'); if (cl) cl.onclick = closeModal;
    const op = $('#updOpenRelease'); if (op) op.onclick = () => { if (res && res.htmlUrl) openExternal(res.htmlUrl); };
  }
  function stopDownloadPolling() {
    if (U.timers.updateDownload) {
      clearInterval(U.timers.updateDownload);
      U.timers.updateDownload = null;
    }
  }
  function renderDownloadDialog() {
    if (!$('#updDlBox')) return;
    const st = U.update.download || {};
    const status = st.status || 'idle';
    let pct = Math.floor(Number(st.progress) || 0);
    if (status === 'downloaded' || status === 'installing' || status === 'installed') pct = 100;
    pct = Math.max(0, Math.min(100, pct));
    const fill = $('#updProgressFill');
    if (fill) {
      fill.style.width = pct + '%';
      fill.classList.toggle('error', status === 'error');
      fill.classList.toggle('done', status === 'downloaded' || status === 'installed');
      fill.classList.toggle('installing', status === 'installing');
    }
    const pctEl = $('#updProgressPct'); if (pctEl) pctEl.textContent = pct + '%';
    const total = Number(st.total) || 0;
    const got = Number(st.downloaded) || 0;
    const info = $('#updDownloadInfo');
    if (info) {
      let text = '';
      if (status === 'downloading') text = total > 0 ? humanSize(Math.min(got, total)) + ' de ' + humanSize(total) : 'Baixando…';
      else if (status === 'downloaded' || status === 'installing' || status === 'installed') text = (total > 0 ? humanSize(total) : '') + (st.assetName ? (total > 0 ? ' · ' : '') + st.assetName : '');
      else if (status === 'error') text = st.assetName || '';
      info.textContent = text;
    }
    const msg = $('#updDownloadMsg');
    if (msg) {
      msg.textContent = st.message || '';
      msg.classList.toggle('error', status === 'error');
      msg.classList.toggle('ok', status === 'downloaded' || status === 'installed');
    }
    const setHidden = (id, hidden) => { const el = $('#' + id); if (el) el.hidden = hidden; };
    const assetName = String(st.assetName || '');
    setHidden('updDlInstall', status !== 'downloaded' || !/\.deb$/i.test(assetName));
    setHidden('updDlRetry', status !== 'error');
    setHidden('updDlRestart', status !== 'installed');
    const retryBtn = $('#updDlRetry');
    if (retryBtn) retryBtn.textContent = U.update.retryMode === 'install' ? 'Tentar instalar novamente' : 'Tentar novamente';
    const closeBtn = $('#updDlClose');
    if (closeBtn) closeBtn.textContent = status === 'downloaded' ? 'Atualizar depois' : 'Fechar';
  }
  function openDownloadDialog(res) {
    const st = U.update.download || {};
    const version = String(st.version || (res && res.latestVersion) || '').replace(/^v/i, '');
    const assetName = st.assetName || (res && res.asset && res.asset.name) || '';
    openModal({
      title: 'Download', icon: 'download', size: 'narrow',
      bodyHtml: '<div class="update-download" id="updDlBox">' +
        '<div class="upd-dl-head"><span class="upd-dl-ico">' + ic('download') + '</span><div><strong id="updDlTitle">Wallpcore Manager' + (version ? ' V' + esc(version) : '') + '</strong><div class="hint">' + esc(assetName) + '</div></div></div>' +
        '<div class="upd-progress-row"><div class="progress-bar upd-progress-bar"><div class="progress-fill" id="updProgressFill" style="width:0%"></div></div><span class="upd-progress-pct" id="updProgressPct">0%</span></div>' +
        '<div class="hint" id="updDownloadInfo"></div>' +
        '<div class="upd-dl-msg" id="updDownloadMsg"></div>' +
        '</div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="updDlClose">Fechar</button>' +
        '<button type="button" class="btn ghost-btn" id="updDlRetry" hidden>Tentar novamente</button>' +
        '<button type="button" class="btn accent-btn" id="updDlInstall" hidden>Instalar agora</button>' +
        '<button type="button" class="btn accent-btn" id="updDlRestart" hidden>Reiniciar agora</button>',
      onClose: () => { stopDownloadPolling(); },
    });
    const closeBtn = $('#updDlClose'); if (closeBtn) closeBtn.onclick = closeModal;
    const installBtn = $('#updDlInstall'); if (installBtn) installBtn.onclick = installDownloadedUpdate;
    const retryBtn = $('#updDlRetry'); if (retryBtn) retryBtn.onclick = retryUpdateDownload;
    const restartBtn = $('#updDlRestart'); if (restartBtn) restartBtn.onclick = restartAppAfterUpdate;
    renderDownloadDialog();
  }
  function startDownloadPolling() {
    stopDownloadPolling();
    const tick = async () => {
      try {
        const st = await rpc('update.status');
        U.update.download = st;
        if ($('#updDlBox')) renderDownloadDialog();
        if (st.status !== 'downloading' && st.status !== 'installing') {
          stopDownloadPolling();
          if (st.status === 'installed') toast('Atualização instalada. Reinicie o aplicativo.', 'ok');
          renderUpdateButton();
        }
      } catch (_) {}
    };
    tick();
    U.timers.updateDownload = setInterval(tick, 250);
  }
  async function beginUpdateDownload(res) {
    const asset = res.asset;
    U.update.downloadSource = res;
    U.update.retryMode = 'download';
    U.update.download = {
      status: 'downloading', progress: 0, downloaded: 0, total: Number(asset.size) || 0,
      version: res.latestVersion || '', assetName: asset.name, path: '', message: 'Iniciando download…', error: '',
    };
    openDownloadDialog(res);
    try {
      const r = await rpc('update.download', {
        url: asset.url, name: asset.name, version: res.latestVersion || '',
        size: Number(asset.size) || 0, sha256: asset.sha256 || '',
      });
      if (r && r.already && r.download) {
        U.update.download = r.download;
        renderDownloadDialog();
      } else {
        if (r && r.download) U.update.download = r.download;
        startDownloadPolling();
      }
    } catch (e) {
      U.update.download = Object.assign({}, U.update.download, { status: 'error', message: e.message || String(e), error: e.message || String(e) });
      renderDownloadDialog();
      toast(e.message || String(e), 'error');
    }
  }
  async function startUpdateDownloadFlow() {
    let res = U.update.result;
    if (!res || !res.hasUpdate) res = await fetchUpdateCheck(true, { notify: true });
    if (!res || res.skipped) return;
    if (!res.hasUpdate) {
      if (!isUpdatesDialogOpen()) openUpdatesDialog();
      return;
    }
    if (!res.asset || !res.asset.url) {
      toast('A release mais recente não possui pacote compatível para download', 'error');
      return;
    }
    let st = null;
    try { st = await rpc('update.status'); } catch (_) {}
    const sameAsset = st && (!st.assetName || st.assetName === res.asset.name);
    if (st && sameAsset && ['downloading', 'downloaded', 'installing', 'installed'].includes(st.status)) {
      U.update.download = st;
      U.update.downloadSource = res;
      if (st.status === 'installed') U.update.retryMode = 'install';
      openDownloadDialog(res);
      if (st.status === 'downloading' || st.status === 'installing') startDownloadPolling();
      return;
    }
    await beginUpdateDownload(res);
  }
  async function installDownloadedUpdate() {
    const st = U.update.download || {};
    U.update.retryMode = 'install';
    try {
      const r = await rpc('update.install', { path: st.path || '' });
      U.update.download = Object.assign({}, st, { status: 'installing', progress: 100, message: (r && r.message) || 'Instalando atualização (autorize no PolicyKit)…' });
      renderDownloadDialog();
      startDownloadPolling();
    } catch (e) {
      U.update.download = Object.assign({}, st, { status: 'error', message: e.message || String(e), error: e.message || String(e) });
      renderDownloadDialog();
      toast(e.message || String(e), 'error');
    }
  }
  function retryUpdateDownload() {
    if (U.update.retryMode === 'install' && U.update.download && U.update.download.path) {
      installDownloadedUpdate();
      return;
    }
    const res = U.update.downloadSource || U.update.result;
    if (res && res.asset) beginUpdateDownload(res);
    else startUpdateDownloadFlow();
  }
  async function restartAppAfterUpdate() {
    try { await rpc('app.relaunch'); }
    catch (e) { toast(e.message || String(e), 'error'); }
  }

  // ------------------------------------------------------------------ AJUDA
  const README_TEXT = [
    'Wallpcore Manager V1.4 — gerenciador de arquivos + wallpaper ao vivo',
    '',
    '• Painel esquerdo: armazenamentos (discos, NVMe, SSD, HD, USB, SD card), locais rápidos, lixeira, rede local (pares P2P, FTP, SMB, WebDAV) e nuvem (Google Drive, OneDrive, Dropbox, Nextcloud/ownCloud e WebDAV pelo rclone embutido).',
    '• Abas: Imagens, Vídeos, Áudio, Documentos e Apps (.deb/.sh instaláveis; pacotes já instalados são ocultados).',
    '• Barra de endereço: clique em qualquer palavra do caminho para abrir a pasta; clique na área após a última palavra para editar o endereço (Backspace apaga, Ctrl+C/Ctrl+V copia/cola, Enter abre e Esc cancela).',
    '• Painel direito: prévia com play/pause/stop/mudo/volume/velocidade/tela cheia/captura, nome do arquivo, detalhes, aplicação (monitores/áreas de trabalho), exibição automática e conversão.',
    '• Wallpaper: imagens via gsettings; vídeos via extensão GNOME (mpv em segundo plano) com aceleração por hardware ou CPU (GPU=0).',
    '• Aparência da janela: Configurações > Aparência da janela permite fundo translúcido com blur (aplicado pela extensão GNOME) e usar ícones/pastas do tema do sistema.',
    '• Atualizações: botão de atualizar na barra superior (e menu Ajuda/Configurações). Verifica releases no GitHub, baixa o .deb com barra de progresso 0–100% e instala via PolicyKit; intervalo automático de 1, 7 ou 30 dias, Pausar Atualizações e Não atualizar.',
    '• Rede local P2P: cada instância é par e anfitriã ao mesmo tempo. A descoberta é automática (UDP 47820); o pareamento usa senha opcional e a escrita é liberada por dispositivo.',
    '• Atalhos: Alt+F (painel esquerdo), Alt+Y (painel direito), Alt+M (menu superior), F11 (tela cheia), Ctrl+F (busca), F5 (atualizar), F2 (renomear), Delete (lixeira), Shift+Delete (excluir permanente), Ctrl+C/X/V/D, Ctrl+Shift+K (janela de atalhos).',
    '',
    'Limitações conhecidas: o GNOME usa o mesmo papel de parede em todas as áreas de trabalho; por monitor o vídeo é suportado pela extensão. No GNOME 50 as contas Google do gvfs não expõem mais os arquivos; conecte o Google Drive pela seção Nuvem (rclone). FTP/SMB/WebDAV de rede continuam abrindo via gvfs/aplicativo padrão. A senha P2P trafega na rede local sem TLS.',
  ].join('\n');

  function helpDialog(topic) {
    const app = U.app || {}; const env = U.env || {}; const caps = app.capabilities || {};
    if (topic === 'readme') {
      openModal({ title: 'Leia-me (README)', icon: 'document', size: 'wide', bodyHtml: '<div class="readme-box">' + esc(README_TEXT) + '</div>', footHtml: '<button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>' });
      return;
    }
    if (topic === 'update') {
      openUpdatesDialog();
      return;
    }
    if (topic === 'contribute') {
      openModal({ title: 'Contribuir', icon: 'share', size: 'narrow', bodyHtml: '<p style="font-size:.95rem;line-height:1.5">Contribuições são bem-vindas! Envie sugestões, relatos de problemas ou melhorias pelo e-mail do mantenedor exibido em <strong>Sobre</strong>, ou compartilhe com outros usuários do GNOME.</p><div class="hint">Este aplicativo é distribuído com o código-fonte Rust em /home/unity/Downloads/wpcore-project/RUST (workspace wpcore-core + wpcore-manager).</div>', footHtml: '<button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>' });
      return;
    }
    if (topic === 'about') {
      const keys = Object.keys(caps);
      openModal({
        title: 'Sobre o Wallpcore', icon: 'logo', size: 'wide',
        bodyHtml: '<div style="display:flex;gap:.8rem;align-items:center"><img src="/logo.svg" alt="" style="width:4rem;height:4rem;border-radius:10px"><div><div style="font-size:1.1rem;font-weight:700">' + esc(app.name || 'Wallpcore Manager V1.4') + '</div><div class="hint">Versão ' + esc(app.version || '1.4.0') + ' · ' + esc(app.id || 'com.wallpcore.manager') + ' · motor Rust (wpcore-core) + Tauri v2/WebKitGTK</div></div></div>' +
          '<div class="kv"><span class="k">Pasta de configuração</span><span class="v">' + esc(app.configDir || '') + '</span><span class="k">Pasta de dados</span><span class="v">' + esc(app.dataDir || '') + '</span><span class="k">Cache</span><span class="v">' + esc(app.cacheDir || '') + '</span><span class="k">Pasta pessoal</span><span class="v">' + esc(app.home || '') + '</span></div>' +
          '<div><div class="hint" style="margin-bottom:.3rem">Recursos detectados no sistema</div><div class="chips-row">' + keys.map((k) => '<span class="chip' + '" style="display:inline-flex;align-items:center;gap:.25rem;padding:.2rem .5rem;border:1px solid var(--border-color);border-radius:99px;font-size:.76rem">' + ic(caps[k] ? 'check' : 'close') + esc(k) + '</span>').join('') + '</div></div>' +
          '<div class="hint">Inspirado no visual do Livecore Studio (Modelo Inspiração). Mantenedor: Flavio Tiago Solai &lt;solai_music@hotmail.com&gt;.</div>',
        footHtml: '<button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
      });
      return;
    }
    if (topic === 'video') {
      const w = env.wallpaper || {};
      openModal({
        title: 'Suporte a vídeo (extensão GNOME)', icon: 'video', size: 'wide',
        bodyHtml: '<p style="font-size:.92rem;line-height:1.5">O vídeo de papel de parede é desenhado pela extensão GNOME <code>wpcore-video@wpcore</code> (v' + esc(w.extensionVersion || 9) + '), que executa o <strong>mpv</strong> em segundo plano, desenha os quadros atrás dos ícones e também aplica o blur de fundo na janela transparente do gerenciador. O Wallpcore instala/atualiza a extensão automaticamente em <code>~/.local/share/gnome-shell/extensions/</code>.</p>' +
          '<div class="kv"><span class="k">Instalada</span><span class="v">' + (w.installed ? 'sim' : 'não') + '</span><span class="k">Habilitada</span><span class="v">' + (w.enabled ? 'sim' : 'não') + '</span><span class="k">Ativa (D-Bus)</span><span class="v">' + (w.active ? 'sim' : 'não') + '</span><span class="k">Pasta</span><span class="v">' + esc(w.extensionDir || '') + '</span></div>' +
          '<div class="hint">' + ic('info') + ' Depois de instalar ou atualizar a extensão, faça logout/login (ou reinicie a sessão GNOME) para carregar o código novo. Alternativas: ' + (env.gnome ? esc(env.gnome) : 'GNOME') + ' · sessão ' + esc(env.sessionType || '?') + '.</div>',
        footHtml: '<button type="button" class="btn ghost-btn" id="hvRefresh">' + ic('refresh') + '<span>Atualizar status</span></button><button type="button" class="btn accent-btn" id="hvInstall">' + ic('download') + '<span>Instalar/atualizar extensão</span></button>',
      });
      $('#hvRefresh').onclick = async () => { U.env = await rpc('env.detect').catch(() => env); helpDialog('video'); };
      $('#hvInstall').onclick = async () => { await installVideoSupport(true); closeModal(); };
      return;
    }
    if (topic === 'network') {
      openModal({
        title: 'Rede local / pareamento', icon: 'peers', size: 'wide',
        bodyHtml: '<div class="readme-box" style="font-family:inherit">Cada instância do Wallpcore é ao mesmo tempo <strong>par</strong> e <strong>anfitriã</strong>: não existe modo cliente/servidor separado.\n\n1. Ao abrir, o app anuncia-se na rede local por UDP (porta 47820) e escuta os anúncios dos outros. O próprio ID e os IPs desta máquina são ignorados — o app nunca conecta a si mesmo.\n2. Dispositivos próximos aparecem em "Rede local". Clique em Parear e combine a senha (se o outro dispositivo usa senha; pode ficar sem senha, só leitura).\n3. Depois de pareado, abra os arquivos do par, baixe, envie a seleção, crie pastas, renomeie ou sincronize uma pasta inteira (incremental por tamanho).\n4. Para permitir que outros pares enviem/apaguem arquivos, ative "Permitir escrita" em Configurar dispositivo. A pasta compartilhada é restrita (nada fora dela é acessível).\n5. USB: celulares/tablets conectados por MTP ou tethering aparecem como locais; para parear por USB/rede use "Adicionar par por IP". FTP/SMB/WebDAV e nuvem ficam em seus próprios itens.\n\nSegurança: a senha viaja em texto na rede local (sem TLS nesta versão). Use apenas em redes confiáveis.</div>',
        footHtml: '<button type="button" class="btn accent-btn" id="hnGo">' + ic('network') + '<span>Abrir Rede local</span></button>',
      });
      $('#hnGo').onclick = () => { closeModal(); U.view = 'network'; U.netSelectedPeer = null; renderTabs(); renderBreadcrumb(); loadNetwork(); };
    }
  }

  async function windowAppearanceDialog() {
    // Atualiza o estado real da extensão/blur antes de abrir o diálogo.
    try {
      const env = await rpc('env.detect');
      if (env) {
        U.env = env;
        if (env.gnomeInfo && env.gnomeInfo.icons) U.themeIcons = env.gnomeInfo.icons;
      }
    } catch (_) {}
    const st = U.settings || {};
    const g = (U.env && U.env.gnomeInfo) || {};
    const w = (U.env && U.env.wallpaper) || {};
    const alpha = Math.round(Math.max(0.35, Math.min(1, Number(st.windowOpacity) || 0.86)) * 100);
    const radius = Math.max(8, Math.min(96, Number(st.windowBlurRadius) || 32));
    const blurStatus = w.active
      ? (w.outdated ? 'extensão antiga em execução — faça logout/login para carregar a v' + (w.extensionVersion || 9) : 'ativa (v' + (w.extensionVersion || 9) + ')')
      : 'extensão inativa no momento — o blur será aplicado ao entrar na sessão';
    const gex = g.extensions || {};
    const bms = gex.blurMyShell || {};
    const dhv = gex.dhruva || {};
    const extLine = 'Blur my Shell: ' + (bms.installed ? (bms.enabled ? 'ativa' : 'instalada') + ' · raio ' + Math.round(Number(bms.radius) || 30) + ' px · brilho ' + (Number(bms.brightness) || 0.6).toFixed(2) : 'ausente') +
      ' · Dhruva: ' + (dhv.installed ? (dhv.enabled ? 'ativa' : 'instalada') + ' · raio ' + Math.round(Number(dhv.borderRadius) || 18) + ' px · opacidade ' + Math.round(Number(dhv.backgroundOpacity) || 75) + '%' : 'ausente');
    openModal({
      title: 'Aparência da janela', icon: 'monitor', size: 'narrow',
      bodyHtml:
        '<label class="monitor-opt"><input type="checkbox" id="waTransparent"' + (st.windowTransparent ? ' checked' : '') + '><span class="mon-name">Janela translúcida (fundo do desktop visível)</span></label>' +
        '<label class="monitor-opt"><input type="checkbox" id="waBlur"' + (st.windowBlur !== false ? ' checked' : '') + '><span class="mon-name">Blur atrás da janela (vidro fosco) pela extensão GNOME</span></label>' +
        '<div class="field"><span>Opacidade do fundo: <strong id="waAlphaVal">' + alpha + '%</strong></span><input id="waAlpha" class="input" type="range" min="35" max="100" step="1" value="' + alpha + '"></div>' +
        '<div class="field"><span>Raio do blur: <strong id="waRadiusVal">' + radius + ' px</strong></span><input id="waRadius" class="input" type="range" min="8" max="96" step="2" value="' + radius + '"></div>' +
        '<label class="monitor-opt"><input type="checkbox" id="waSysIcons"' + (st.systemIcons ? ' checked' : '') + '><span class="mon-name">Usar ícones do tema do GNOME (' + esc(g.iconTheme || 'Adwaita') + ') com fallback</span></label>' +
        '<div class="hint">' + ic('info') + ' Extensão de vídeo/blur: ' + esc(blurStatus) + '. O tema de ícones e as pastas localizadas (user-dirs.dirs) são lidos do GNOME automaticamente. Personalizações lidas das extensões: ' + esc(extLine) + '.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="waCancel">Cancelar</button><button type="button" class="btn accent-btn" id="waOk">' + ic('check') + '<span>Aplicar</span></button>',
      onClose: () => applyVisualSettings(),
    });
    const syncPreview = () => {
      const on = $('#waTransparent').checked;
      document.documentElement.classList.toggle('window-transparent', on);
      document.body.classList.toggle('window-transparent', on);
      document.documentElement.style.setProperty('--win-alpha', (Math.max(35, Math.min(100, Number($('#waAlpha').value) || 86)) / 100).toFixed(2));
      $('#waAlphaVal').textContent = $('#waAlpha').value + '%';
      $('#waRadiusVal').textContent = $('#waRadius').value + ' px';
    };
    ['waTransparent', 'waBlur', 'waAlpha', 'waRadius', 'waSysIcons'].forEach((id) => {
      const el = $('#' + id); if (el) el.addEventListener('input', syncPreview);
    });
    $('#waCancel').onclick = closeModal;
    $('#waOk').onclick = async () => {
      try {
        await patchSettings({
          windowTransparent: $('#waTransparent').checked,
          windowBlur: $('#waBlur').checked,
          windowOpacity: Math.max(0.35, Math.min(1, Number($('#waAlpha').value) / 100)),
          windowBlurRadius: Math.max(8, Math.min(96, Number($('#waRadius').value) || 32)),
          systemIcons: $('#waSysIcons').checked,
        });
        closeModal();
        renderLeft(); renderContent(); renderRight();
        toast('Aparência da janela atualizada', 'ok');
      } catch (e) { toast(e.message || String(e), 'error'); }
    };
  }

  async function envDialog() {
    try {
      U.env = await rpc('env.detect');
      U.themeIcons = (U.env && U.env.gnomeInfo && U.env.gnomeInfo.icons) || U.themeIcons;
      applyVisualSettings();
    } catch (_) {}
    const env = U.env || {}; const caps = env.capabilities || {}; const w = env.wallpaper || {};
    const gi = env.gnomeInfo || {};
    openModal({
      title: 'Ambiente e diagnóstico', icon: 'sliders', size: 'wide',
      bodyHtml: '<div class="kv">' +
        [['Sessão', env.sessionType], ['Desktop', env.desktop], ['Wayland', env.wayland ? 'sim' : 'não'], ['GNOME', env.gnome], ['Tema GNOME', (gi.iconTheme || '—') + (gi.dark ? ' · escuro' : ' · claro')], ['Extensões visuais', ((gi.extensions || {}).blurMyShell && gi.extensions.blurMyShell.installed ? 'Blur my Shell' + (gi.extensions.blurMyShell.enabled ? ' (ativa)' : ' (instalada)') : 'Blur my Shell ausente') + ' · ' + ((gi.extensions || {}).dhruva && gi.extensions.dhruva.installed ? 'Dhruva' + (gi.extensions.dhruva.enabled ? ' (ativa)' : ' (instalada)') : 'Dhruva ausente')], ['GPUs', (env.gpus || []).join(', ') || 'nenhuma detectada'], ['NVIDIA', env.nvidia ? 'sim' : 'não'], ['Extensão vídeo', (w.installed ? 'instalada' : 'ausente') + ' · ' + (w.enabled ? 'habilitada' : 'desabilitada') + ' · ' + (w.active ? 'ativa' : 'inativa') + (w.extensionVersion ? ' (v' + w.extensionVersion + ')' : '')]]
          .map(([k, v]) => '<span class="k">' + esc(k) + '</span><span class="v">' + esc(String(v == null || v === '' ? '—' : v)) + '</span>').join('') + '</div>' +
        '<div><div class="hint" style="margin-bottom:.3rem">Ferramentas e recursos</div><div class="chips-row">' + Object.keys(caps).map((k) => '<span style="display:inline-flex;align-items:center;gap:.25rem;padding:.2rem .5rem;border:1px solid var(--border-color);border-radius:99px;font-size:.76rem" class="' + (caps[k] ? 'badge-ok' : 'badge-danger') + '">' + ic(caps[k] ? 'check' : 'close') + esc(k) + '</span>').join('') + '</div></div>' +
        '<div class="hint">Aceleração de vídeo (hwdec): ' + (env.hwdecOptions || []).map((o) => esc(o.label)).join(' · ') + '. Em GPUs antigas ou drivers problemáticos, escolha "Desativado — CPU (GPU=0)" em Configurações → Aceleração por hardware.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="edCopy">' + ic('copy') + '<span>Copiar diagnóstico</span></button><button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>',
    });
    $('#edCopy').onclick = () => copyText(JSON.stringify({ env, app: U.app && { name: U.app.name, version: U.app.version } }, null, 2));
  }

  function batteryDialog() {
    const st = U.settings || {};
    openModal({
      title: 'Bateria e vídeo de wallpaper', icon: 'battery', size: 'narrow',
      bodyHtml: '<div id="batInfo" class="hint">Lendo estado da bateria…</div>' +
        '<label class="monitor-opt"><input type="checkbox" id="batEnable"' + (st.pauseOnBattery ? ' checked' : '') + '><span class="mon-name">Desativar/pausar o vídeo quando a bateria estiver baixa</span></label>' +
        '<div class="field"><span>Limite de carga da bateria (%) — 0 desliga</span><input id="batLimit" class="input" type="number" min="0" max="100" value="' + (Number(st.batteryLimit) || 0) + '"></div>' +
        '<div class="hint">Quando o limite é atingido e o notebook está na bateria, o mpv do wallpaper é pausado automaticamente; ao voltar a carga ou conectar o carregador, o vídeo é retomado.</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="batOk">' + ic('check') + '<span>Salvar</span></button>',
    });
    rpc('battery.status').then((b) => {
      const el = $('#batInfo'); if (!el) return;
      el.innerHTML = b.capacity == null ? 'Nenhuma bateria detectada neste dispositivo (o limite não terá efeito).' : 'Bateria: <strong>' + b.capacity + '%</strong> · ' + (b.discharging ? 'descarregando' : 'na tomada/carregando');
    }).catch(() => { const el = $('#batInfo'); if (el) el.textContent = 'Não foi possível ler a bateria.'; });
    $('#batOk').onclick = async () => {
      try { await patchSettings({ batteryLimit: Math.max(0, Math.min(100, Number($('#batLimit').value) || 0)), pauseOnBattery: $('#batEnable').checked }); closeModal(); toast('Configurações de bateria salvas', 'ok'); checkPauseState(true); } catch (e) { toast(e.message, 'error'); }
    };
  }

  async function installVideoSupport(silent) {
    try {
      const r = await rpc('wallpaper.installSupport');
      toast(r.message || 'Suporte a vídeo instalado', 'ok');
      if (!silent) {
        openModal({ title: 'Suporte a vídeo', icon: 'video', size: 'narrow', bodyHtml: '<p style="font-size:.95rem;line-height:1.5">' + esc(r.message || '') + '</p><div class="kv"><span class="k">Pasta da extensão</span><span class="v">' + esc(r.extDir || '') + '</span><span class="k">Dados</span><span class="v">' + esc(r.dataDir || '') + '</span><span class="k">Arquivos atualizados</span><span class="v">' + (r.changed ? 'sim' : 'não') + '</span></div>', footHtml: '<button type="button" class="btn accent-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Fechar</button>' });
      }
      refreshWallStatus();
    } catch (e) { toast(e.message, 'error'); }
  }

  function resetSettingsDialog() {
    confirmDialog('Resetar preferências', 'Todas as preferências (painéis, ícones personalizados, atalhos, pastas adicionadas, conexões e configuração de rede) voltarão aos padrões. Seus arquivos não são afetados.', 'Resetar', async () => {
      const r = await rpc('settings.reset');
      U.settings = r; if (U.app) U.app.settings = r;
      U.clipboard = null; U.sidebarSections = {}; U.rightSections = {};
      applyVisualSettings(); renderChrome(); await loadLeftData(); await reloadCurrent(true); renderRight();
      toast('Preferências restauradas', 'ok');
    }, true);
  }

  function quitApp() {
    confirmDialog('Sair do Wallpcore', 'Fechar o Wallpcore Manager? Se houver um vídeo ao vivo aplicado, ele continua no papel de parede (a extensão permanece ativa).', 'Sair', async () => {
      try { await rpc('app.quit'); } catch (_) {}
      document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;color:#f1f3f5;background:#101215">Wallpcore Manager encerrado. Você já pode fechar esta janela.</div>';
    });
  }

  // ------------------------------------------------------------------ PERSONALIZAR ÍCONE / RÓTULO
  function openCustomizeDialog(opts) {
    const baseIcon = opts.icon || 'folder';
    const baseLabel = opts.label || '';
    let picked = ovIcon(opts.key, baseIcon);
    const curLabel = ovLabel(opts.key, baseLabel);
    const initialImg = String(picked).startsWith(IMG_OV_PREFIX) ? picked.slice(IMG_OV_PREFIX.length) : '';
    openModal({
      title: 'Personalizar ícone e nome', icon: 'edit', size: 'wide',
      bodyHtml: '<div class="hint">Elemento: <code>' + esc(opts.key) + '</code> (' + esc(opts.kind || 'item') + '). Escolha um ícone minimalista ou use uma imagem personalizada e, se quiser, renomeie o rótulo exibido.</div>' +
        '<div class="field"><span>Rótulo exibido</span><input id="czLabel" class="input" value="' + esc(curLabel) + '" maxlength="60"></div>' +
        '<div class="field"><span>Ícone personalizado (imagem)</span>' +
          '<div class="field-row"><input id="czImgPath" class="input" placeholder="/caminho/icone.png" value="' + esc(initialImg) + '">' +
          '<button type="button" class="btn" id="czPickImg">' + ic('folder-open') + '<span>Escolher…</span></button>' +
          '<button type="button" class="btn ghost-btn" id="czClearImg" title="Usar um ícone da lista abaixo">' + ic('refresh') + '<span>Limpar</span></button></div>' +
          '<div class="hint">Formatos aceitos: .svg, .png, .jpg, .jpeg, .bmp, .gif</div>' +
          '<div class="cz-preview" id="czPreview"></div>' +
        '</div>' +
        '<div class="field"><span>Ícones disponíveis</span><input id="czSearch" class="input" placeholder="Filtrar ícones (ex.: folder, video, cloud)…"></div>' +
        '<div class="icon-grid" id="czGrid"></div>',
      footHtml: '<button type="button" class="btn ghost-btn" id="czReset">' + ic('refresh') + '<span>Restaurar padrão</span></button><button type="button" class="btn" id="czCancel">Cancelar</button><button type="button" class="btn accent-btn" id="czSave">' + ic('check') + '<span>Aplicar</span></button>',
    });
    const grid = $('#czGrid');
    const imgInput = $('#czImgPath');
    const preview = $('#czPreview');
    const refreshPreview = () => {
      const imgPath = (imgInput.value || '').trim();
      const shown = imgPath ? IMG_OV_PREFIX + imgPath : picked;
      preview.innerHTML = '<span class="cz-preview-label">Prévia</span><span class="cz-preview-icon">' + renderIcon(shown) + '</span><code>' + esc(imgPath || String(picked).replace(IMG_OV_PREFIX, '') || '') + '</code>';
    };
    const syncGridActive = () => {
      const imgMode = !!imgInput.value.trim() || String(picked).startsWith(IMG_OV_PREFIX);
      $$('.icon-choice', grid).forEach((x) => x.classList.toggle('active', !imgMode && x.dataset.icon === picked));
    };
    const renderGrid = (filter) => {
      const f = (filter || '').toLowerCase();
      const names = window.Icons.names.filter((n) => !f || n.includes(f));
      grid.innerHTML = names.map((n) => '<button type="button" class="icon-choice' + (n === picked ? ' active' : '') + '" data-icon="' + n + '" title="' + n + '">' + ic(n) + '<span>' + n + '</span></button>').join('') || '<div class="side-empty">Nenhum ícone encontrado.</div>';
      $$('.icon-choice', grid).forEach((b) => b.onclick = () => {
        picked = b.dataset.icon;
        imgInput.value = '';
        syncGridActive();
        refreshPreview();
      });
      syncGridActive();
    };
    renderGrid('');
    refreshPreview();
    $('#czSearch').oninput = (e) => renderGrid(e.target.value);
    imgInput.oninput = () => {
      const v = imgInput.value.trim();
      if (v) picked = IMG_OV_PREFIX + v;
      else if (String(picked).startsWith(IMG_OV_PREFIX)) picked = baseIcon;
      syncGridActive();
      refreshPreview();
    };
    $('#czPickImg').onclick = async () => {
      try {
        const r = await rpc('dialog.pickFile', { title: 'Escolher imagem para o ícone', filter: 'Imagens | *.svg *.png *.jpg *.jpeg *.bmp *.gif' });
        if (!r || r.cancelled || !r.path) return;
        if (!isValidIconImage(r.path)) { toast('Formato não suportado. Use .svg, .png, .jpg, .jpeg, .bmp ou .gif', 'error'); return; }
        imgInput.value = r.path;
        picked = IMG_OV_PREFIX + r.path;
        syncGridActive();
        refreshPreview();
      } catch (e) { toast(e.message || String(e), 'error'); }
    };
    $('#czClearImg').onclick = () => {
      imgInput.value = '';
      if (String(picked).startsWith(IMG_OV_PREFIX)) picked = baseIcon;
      syncGridActive();
      refreshPreview();
    };
    $('#czCancel').onclick = closeModal;
    $('#czReset').onclick = async () => {
      try {
        await patchSettings({ iconOverrides: { [opts.key]: '' }, labelOverrides: { [opts.key]: '' } });
        closeModal(); await refreshAllViews(); toast('Padrão restaurado', 'ok');
      } catch (e) { toast(e.message, 'error'); }
    };
    $('#czSave').onclick = async () => {
      const imgPath = (imgInput.value || '').trim();
      let finalIcon = picked;
      if (imgPath) {
        if (!isValidIconImage(imgPath)) { toast('Formato de imagem inválido. Use .svg, .png, .jpg, .jpeg, .bmp ou .gif', 'error'); return; }
        finalIcon = IMG_OV_PREFIX + imgPath;
      }
      const labelVal = $('#czLabel').value.trim();
      try {
        await patchSettings({ iconOverrides: { [opts.key]: finalIcon === baseIcon ? '' : finalIcon }, labelOverrides: { [opts.key]: labelVal === baseLabel ? '' : labelVal } });
        closeModal(); await refreshAllViews(); toast('Personalização salva', 'ok');
      } catch (e) { toast(e.message, 'error'); }
    };
  }
  async function refreshAllViews() {
    renderChrome(); renderLeft(); renderContent(); renderRight();
    applyVisualSettings();
  }

  // ------------------------------------------------------------------ CONVERTER (janela com abas)
  function openConvertDialog(tab, preselectPath) {
    const st = U.settings || {};
    const entry = preselectPath ? { path: preselectPath, name: baseName(preselectPath) } : currentSelectedEntry();
    const inputPath = (entry && !entry.isDir ? entry.path : (U.preview.path || ''));
    const conv = { tab: tab || 'audio', audio: { format: st.convertAudio || 'mp3', bitrate: 192, outDir: '' }, video: { format: st.convertVideo || 'mp4', mode: st.convertMode === 'cbr' ? 'cbr' : 'vbr', crf: Number(st.convertQuality) || 23, bitrate: Number(st.convertBitrate) || 6000, resolution: st.convertResolution || 'original', fps: 0, audioBitrate: 192, outDir: '' } };
    const renderBody = (formats) => {
      const a = conv.audio, v = conv.video;
      const lossless = (formats.audio.find((f) => f.id === a.format) || {}).lossless;
      let html = '<div class="field"><span>Arquivo de origem</span><input id="cvInput" class="input" value="' + esc(inputPath) + '" placeholder="/caminho/do/arquivo.mp4"></div>' +
        '<div class="modal-tabs"><button type="button" class="modal-tab' + (conv.tab === 'audio' ? ' active' : '') + '" data-cvtab="audio">' + ic('audio') + 'Áudio</button><button type="button" class="modal-tab' + (conv.tab === 'video' ? ' active' : '') + '" data-cvtab="video">' + ic('video') + 'Vídeo</button></div>';
      if (conv.tab === 'audio') {
        html += '<div class="form-grid"><label class="field"><span>Formato de saída</span><select id="cvAFormat" class="input">' + formats.audio.map((f) => '<option value="' + f.id + '"' + (f.id === a.format ? ' selected' : '') + '>' + esc(f.label) + (f.lossless ? ' — sem perdas' : '') + '</option>').join('') + '</select></label>' +
          '<label class="field"><span>Qualidade / bitrate</span><select id="cvABitrate" class="input"' + (lossless ? ' disabled' : '') + '>' + [96, 128, 192, 256, 320].map((b) => '<option value="' + b + '"' + (b === a.bitrate ? ' selected' : '') + '>' + b + ' kbps' + (b === 192 ? ' (recomendado)' : '') + '</option>').join('') + '</select></label>' +
          '<label class="field full"><span>Pasta de saída (vazio = ao lado do arquivo)</span><input id="cvAOut" class="input" value="' + esc(a.outDir) + '"></label></div>' +
          '<div class="hint">' + ic('info') + ' O áudio é extraído/convertido pelo ffmpeg em segundo plano. Formatos sem perdas ignoram o bitrate. Acompanhe o progresso na seção Tarefas do painel direito.</div>';
      } else {
        html += '<div class="form-grid"><label class="field"><span>Formato de saída</span><select id="cvVFormat" class="input">' + formats.video.map((f) => '<option value="' + f.id + '"' + (f.id === v.format ? ' selected' : '') + '>' + esc(f.label) + '</option>').join('') + '</select></label>' +
          '<label class="field"><span>Modo de taxa</span><select id="cvVMode" class="input"><option value="vbr"' + (v.mode === 'vbr' ? ' selected' : '') + '>VBR — qualidade constante (CRF)</option><option value="cbr"' + (v.mode === 'cbr' ? ' selected' : '') + '>CBR — taxa fixa (bitrate)</option></select></label>' +
          '<label class="field"><span>Qualidade (CRF, menor = melhor)</span><input id="cvVCrf" class="input" type="number" min="0" max="51" value="' + v.crf + '"' + (v.mode === 'cbr' ? ' disabled' : '') + '></label>' +
          '<label class="field"><span>Bitrate do vídeo (kbps, CBR)</span><input id="cvVBitrate" class="input" type="number" min="200" max="100000" step="100" value="' + v.bitrate + '"' + (v.mode === 'vbr' ? ' disabled' : '') + '></label>' +
          '<label class="field"><span>Resolução</span><select id="cvVRes" class="input">' + [['original', 'Original'], ['2160p', '2160p (4K)'], ['1440p', '1440p (2K)'], ['1080p', '1080p (Full HD)'], ['720p', '720p (HD)'], ['480p', '480p']].map(([id, l]) => '<option value="' + id + '"' + (id === v.resolution ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></label>' +
          '<label class="field"><span>FPS (0 = manter original)</span><input id="cvVFps" class="input" type="number" min="0" max="240" value="' + v.fps + '"></label>' +
          '<label class="field"><span>Bitrate do áudio</span><select id="cvVAudio" class="input">' + [128, 192, 256, 320].map((b) => '<option value="' + b + '"' + (b === v.audioBitrate ? ' selected' : '') + '>' + b + ' kbps</option>').join('') + '</select></label>' +
          '<label class="field full"><span>Pasta de saída (vazio = ao lado do arquivo)</span><input id="cvVOut" class="input" value="' + esc(v.outDir) + '"></label></div>' +
          '<div class="hint">' + ic('info') + ' MP4/MKV/AVI usam H.264 (libx264) com aceleração por software para máxima compatibilidade; WEBM usa VP9/Opus. Acompanhe o progresso na seção Tarefas.</div>';
      }
      return html;
    };
    openModal({
      title: 'Converter arquivo', icon: 'convert', size: 'wide', bodyHtml: '<div class="side-empty">Carregando formatos…</div>',
      footHtml: '<button type="button" class="btn ghost-btn" onclick="document.getElementById(\'modalCloseBtn\').click()">Cancelar</button><button type="button" class="btn accent-btn" id="cvStart">' + ic('convert') + '<span>Iniciar conversão</span></button>',
    });
    rpc('convert.formats').then((formats) => {
      U.convertFormats = formats;
      const body = $('#modalBody');
      const paint = () => {
        // preserva o que já foi digitado antes de trocar de aba
        syncConvInputs();
        body.innerHTML = renderBody(formats);
        $$('[data-cvtab]', body).forEach((b) => b.onclick = () => { conv.tab = b.dataset.cvtab; paint(); });
        const mode = $('#cvVMode'); if (mode) mode.onchange = () => { conv.video.mode = mode.value; paint(); };
        const af = $('#cvAFormat'); if (af) af.onchange = () => { conv.audio.format = af.value; paint(); };
      };
      const syncConvInputs = () => {
        const inp = $('#cvInput'); if (inp) conv.input = inp.value.trim();
        if (conv.tab === 'audio') {
          if ($('#cvAFormat')) conv.audio.format = $('#cvAFormat').value;
          if ($('#cvABitrate')) conv.audio.bitrate = Number($('#cvABitrate').value) || 192;
          if ($('#cvAOut')) conv.audio.outDir = $('#cvAOut').value.trim();
        } else {
          if ($('#cvVFormat')) conv.video.format = $('#cvVFormat').value;
          if ($('#cvVMode')) conv.video.mode = $('#cvVMode').value;
          if ($('#cvVCrf')) conv.video.crf = Number($('#cvVCrf').value) || 23;
          if ($('#cvVBitrate')) conv.video.bitrate = Number($('#cvVBitrate').value) || 6000;
          if ($('#cvVRes')) conv.video.resolution = $('#cvVRes').value;
          if ($('#cvVFps')) conv.video.fps = Number($('#cvVFps').value) || 0;
          if ($('#cvVAudio')) conv.video.audioBitrate = Number($('#cvVAudio').value) || 192;
          if ($('#cvVOut')) conv.video.outDir = $('#cvVOut').value.trim();
        }
      };
      conv.input = inputPath;
      paint();
      // atualiza o estado "sem perdas" ao trocar formato de áudio já tratado por paint()
      const startBtn = $('#cvStart');
      if (startBtn) startBtn.onclick = async () => {
        syncConvInputs();
        const input = (conv.input || '').trim(); if (!input) { toast('Informe o arquivo de origem', 'info'); return; }
        startBtn.disabled = true;
        try {
          let r;
          if (conv.tab === 'audio') {
            r = await rpc('convert.audio', { input, format: conv.audio.format, bitrate: conv.audio.bitrate, outDir: conv.audio.outDir });
            await patchSettings({ convertAudio: conv.audio.format, convertBitrate: conv.audio.bitrate }, { silent: true });
          } else {
            r = await rpc('convert.video', { input, format: conv.video.format, mode: conv.video.mode, crf: conv.video.crf, bitrate: conv.video.bitrate, resolution: conv.video.resolution, fps: conv.video.fps, audioBitrate: conv.video.audioBitrate, outDir: conv.video.outDir });
            await patchSettings({ convertVideo: conv.video.format, convertMode: conv.video.mode, convertQuality: conv.video.crf, convertBitrate: conv.video.bitrate, convertResolution: conv.video.resolution }, { silent: true });
          }
          toast(r.message || 'Conversão iniciada', 'ok'); closeModal(); loadJobs(); startJobsPolling(); U.rightSections.jobs = false; renderRight();
        } catch (e) { toast(e.message, 'error'); startBtn.disabled = false; }
      };
    }).catch((e) => { $('#modalBody').innerHTML = '<div class="side-empty">' + esc(e.message || 'Não foi possível carregar os formatos') + '</div>'; });
  }

  // ------------------------------------------------------------------ BUSCA
  async function runSearch(force) {
    const input = $('#searchInput');
    const q = (input.value || '').trim();
    if (!q) { if (U.view === 'search') await restoreFromSearch(); return; }
    if (!U.search.active) {
      U.search.prev = { view: U.view, dir: U.dir, tab: U.tab };
      U.search.root = U.dir || U.home;
      U.search.active = true;
    }
    U.search.query = q; U.view = 'search'; U.selection.clear();
    setLoading(true);
    $('#empty').hidden = true;
    renderTabs(); renderBreadcrumb(); renderStatus();
    try {
      const r = await rpc('dir.search', { root: U.search.root, query: q, limit: 600 });
      U.search.results = r.entries || [];
    } catch (e) { toast(e.message, 'error'); U.search.results = []; }
    setLoading(false);
    renderContent(); renderStatus();
  }
  async function restoreFromSearch() {
    const prev = U.search.prev || { view: 'files', dir: U.dir || U.home, tab: U.tab };
    U.search.active = false; U.search.query = ''; U.search.results = []; U.search.prev = null;
    const inp = $('#searchInput'); if (inp) inp.value = '';
    U.view = 'files'; U.selection.clear();
    renderTabs(); renderBreadcrumb();
    await loadDir(prev.dir || U.dir || U.home);
  }

  // ------------------------------------------------------------------ CHROME
  function renderChrome() {
    if (!U.settings) return;
    applyVisualSettings();
    renderMenus();
    renderTabs();
    renderBreadcrumb();
    renderFolderStrip();
    renderStatus();
    renderRight();
    renderUpdateButton();
  }

  function renderStaticButtons() {
    const set = (id, iconName) => { const el = $('#' + id); if (el) el.innerHTML = ic(iconName); };
    set('backBtn', 'chevron-left'); set('forwardBtn', 'chevron-right');
    set('downBtn', 'arrow-down'); set('homeBtn', 'home');
    set('copyAddrBtn', 'copy');
    set('searchIcon', 'search'); set('zoomOutBtn', 'zoom-out'); set('zoomInBtn', 'zoom-in');
    set('collapseLeftBtn', 'chevron-left'); set('collapseRightBtn', 'chevron-right');
    set('accentBtn', 'palette'); set('bgColorBtn', 'brush-window'); set('gearBtn', 'settings');
    set('updateBtn', 'download');
    set('modalCloseBtn', 'close');
    updateTabsActions();
    renderUpdateButton();
  }

  // ------------------------------------------------------------------ ATALHOS DE TECLADO
  function comboFromEvent(ev) {
    const parts = [];
    if (ev.ctrlKey) parts.push('Ctrl');
    if (ev.altKey) parts.push('Alt');
    if (ev.shiftKey) parts.push('Shift');
    let k = ev.key || '';
    if (['Control', 'Alt', 'Shift', 'Meta', 'OS'].includes(k)) return '';
    if (k === ' ') k = 'Space';
    else if (k === 'Escape') k = 'Esc';
    else if (k === 'ArrowUp') k = 'Up'; else if (k === 'ArrowDown') k = 'Down';
    else if (k === 'ArrowLeft') k = 'Left'; else if (k === 'ArrowRight') k = 'Right';
    else if (k === 'Esc') k = 'Esc';
    else if (k.length === 1) k = k.toUpperCase();
    if (!k) return '';
    parts.push(k);
    return parts.join('+');
  }
  function normCombo(keys) {
    if (!keys) return '';
    const parts = String(keys).split('+').map((s) => s.trim()).filter(Boolean);
    const mods = []; let key = '';
    for (const part of parts) {
      const low = part.toLowerCase();
      if (low === 'ctrl' || low === 'control') mods.push('ctrl');
      else if (low === 'alt') mods.push('alt');
      else if (low === 'shift') mods.push('shift');
      else key = low === 'space' ? 'space' : low;
    }
    const order = ['ctrl', 'alt', 'shift'].filter((m) => mods.includes(m));
    if (key) order.push(key);
    return order.join('+');
  }
  function shortcutMap() {
    const map = {};
    const list = (U.settings && U.settings.shortcuts) || [];
    for (const s of list) {
      if (!s || !s.keys || !s.action) continue;
      const k = normCombo(s.keys);
      if (k) map[k] = s.action;
    }
    return map;
  }
  function handleShortcutAction(action, ev) {
    switch (action) {
      case 'toggle-left': patchSettings({ showLeft: !U.settings.showLeft }).catch((e) => toast(e.message, 'error')); return true;
      case 'toggle-right': patchSettings({ showRight: !U.settings.showRight }).catch((e) => toast(e.message, 'error')); return true;
      case 'toggle-menu': toggleMenuBar(); return true;
      case 'fullscreen': if (U.preview.fs) exitPreviewFs(); else toggleFullscreen(); return true;
      case 'focus-search': { const i = $('#searchInput'); if (i) { i.focus(); i.select(); } return true; }
      case 'refresh': loadLeftData().catch(() => {}); reloadCurrent(true); return true;
      case 'trash': if (U.view === 'trash' || U.view === 'network' || U.view === 'apps' || U.view === 'duplicates' || U.view === 'jobs') return false; trashSelection(); return true;
      case 'delete-permanent': if (!U.selection.size) return false; deletePermanentSelection(); return true;
      case 'copy': if (!U.selection.size) return false; clipboardAction('copy'); return true;
      case 'cut': if (!U.selection.size) return false; clipboardAction('cut'); return true;
      case 'paste': pasteAction(); return true;
      case 'duplicate': if (!U.selection.size) return false; duplicateSelection(); return true;
      case 'apply': { const e = currentSelectedEntry(); if (e && !e.isDir && (e.category === 'image' || e.category === 'video')) applyWallpaper(e.path, e.category === 'video' ? 'video' : 'image').catch((err) => toast(err.message || String(err), 'error')); else if (e) primaryAction(e); return true; }
      case 'shortcuts-window': openShortcutsWindow(); return true;
      case 'toggle-details': toggleDetailsSection(); return true;
      case 'rename': if (U.selection.size !== 1) return false; renameSelection(); return true;
      case 'help-readme': helpDialog('readme'); return true;
      case 'new-folder': if (U.view === 'files') newFolderDialog(); else openFilesView().then(newFolderDialog); return true;
      case 'add-folder': addFolderDialog(); return true;
      case 'next-wallpaper': slideshowNext(true); return true;
      default: return false;
    }
  }
  function fallbackShortcut(combo) {
    const map = {
      'f1': 'help-readme', 'f2': 'rename', 'ctrl+shift+n': 'new-folder', 'ctrl+o': 'add-folder',
      'ctrl+l': 'focus-search', 'ctrl+shift+d': 'toggle-details', 'ctrl+alt+n': 'next-wallpaper',
    };
    return map[combo] || '';
  }
  function moveSelectionByKey(key) {
    const grid = $('#grid');
    if (!grid || grid.hidden) return false;
    let list = Array.from(grid.querySelectorAll('.card')).map((c) => entryByPath(c.dataset.path)).filter(Boolean);
    if (!list.length) list = (U.visible || []).filter((e) => e && e.path);
    if (!list.length) return false;
    const idxOf = (p) => list.findIndex((e) => e.path === p);
    let cur = U.anchor ? idxOf(U.anchor) : -1;
    if (cur < 0) { for (const p of U.selection) { const i = idxOf(p); if (i >= 0) { cur = i; break; } } }
    const isList = U.settings && U.settings.viewMode === 'list';
    let cols = 1;
    if (!isList) {
      const gtc = getComputedStyle(grid).gridTemplateColumns || '';
      cols = Math.max(1, gtc.split(/\s+/).filter((x) => x && x !== 'none').length);
    }
    let next = 0;
    if (cur < 0) next = 0;
    else if (key === 'ArrowRight') next = cur + 1;
    else if (key === 'ArrowLeft') next = cur - 1;
    else if (key === 'ArrowDown') next = cur + cols;
    else if (key === 'ArrowUp') next = cur - cols;
    next = Math.max(0, Math.min(list.length - 1, next));
    if (next === cur && U.selection.has(list[next].path)) return true;
    const entry = list[next];
    selectSingle(entry);
    renderSelectionDependent();
    setPreview(entry);
    const card = Array.from(grid.querySelectorAll('.card')).find((c) => c.dataset.path === entry.path);
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return true;
  }
  function onGlobalKeyDown(ev) {
    if (handleShortcutCapture(ev)) return;
    if (ev.key === 'Escape' && ev.target && ev.target.id === 'addrInput') {
      ev.preventDefault(); ev.stopPropagation(); stopAddrEdit(); return;
    }
    // Alt+F4: fecha a prévia em tela cheia antes de deixar o sistema fechar a janela
    if (ev.altKey && ev.key === 'F4') {
      if (U.preview.fs) { ev.preventDefault(); exitPreviewFs(); }
      return;
    }
    if (ev.key === 'Escape') {
      const backdrop = $('#modalBackdrop');
      if (backdrop && !backdrop.hidden) { ev.preventDefault(); closeModal(); return; }
      if (U.ctx) { closeContext(); return; }
      if (U.dropdown) { closeDropdown(); return; }
      if (U.preview.fs) { ev.preventDefault(); exitPreviewFs(); return; }
      if (U.view === 'search') { restoreFromSearch(); return; }
      if (U.fileTypeFilter) { clearFileTypeFilter(); return; }
      const tgt = ev.target || {};
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName || '') || tgt.isContentEditable) { if (tgt.blur) tgt.blur(); return; }
      if (U.ctxPinned) { U.ctxPinned = false; closeContextSubs(); return; }
      return;
    }
    const target = ev.target || {};
    const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || '') || target.isContentEditable;
    const modalOpen = $('#modalBackdrop') && !$('#modalBackdrop').hidden;
    if (ev.key === 'F11') { ev.preventDefault(); handleShortcutAction('fullscreen', ev); return; }
    if (inField || modalOpen) return;
    // Setas navegam entre todos os arquivos exibidos (grade/lista), atualizando seleção e prévia.
    if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !U.dropdown && !U.ctx &&
        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key) &&
        ['files', 'category', 'search'].includes(U.view)) {
      if (moveSelectionByKey(ev.key)) { ev.preventDefault(); ev.stopPropagation(); return; }
    }
    // Navegação estilo navegador: Alt+← volta, Alt+→ avança, Alt+↑ sobe até a raiz, Alt+↓ volta à última pasta vista.
    if (ev.altKey && !ev.ctrlKey && !ev.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key)) {
      ev.preventDefault(); ev.stopPropagation();
      const nav = ev.key === 'ArrowLeft' ? goBack : ev.key === 'ArrowRight' ? goForward : ev.key === 'ArrowUp' ? goUp : goDown;
      Promise.resolve(nav()).catch((err) => toast(err.message || String(err), 'error'));
      return;
    }
    const combo = comboFromEvent(ev);
    if (!combo) return;
    const key = normCombo(combo);
    const action = shortcutMap()[key] || fallbackShortcut(key);
    if (!action) return;
    let handled = false;
    try { handled = handleShortcutAction(action, ev); } catch (e) { toast(e.message || String(e), 'error'); handled = true; }
    if (handled) { ev.preventDefault(); ev.stopPropagation(); }
  }

  // ------------------------------------------------------------------ PAUSA POR BATERIA / TELA CHEIA
  async function checkPauseState() {
    const st = U.settings || {};
    if (!st.pauseOnBattery && !st.pauseFullscreen && !st.pauseMaximized) {
      if (U.pauseActive) { U.pauseActive = false; rpc('wallpaper.setPaused', { paused: false }).then(() => {}).catch(() => {}); }
      return;
    }
    try {
      const r = await rpc('wallpaper.pauseCheck');
      const want = !!r.shouldPause;
      if (want !== !!U.pauseActive) {
        U.pauseActive = want;
        await rpc('wallpaper.setPaused', { paused: want }).catch(() => {});
        if (want) {
          const why = (r.reasons || []).map((x) => x === 'fullscreen' ? 'janela em tela cheia' : x === 'maximized' ? 'janela maximizada' : x === 'battery' ? 'bateria em ' + (r.battery != null ? r.battery + '%' : 'nível baixo') : x).join(', ');
          toast('Vídeo do wallpaper pausado' + (why ? ': ' + why : ''), 'info');
        } else {
          toast('Vídeo do wallpaper retomado', 'info');
        }
      }
    } catch (_) { /* silencioso */ }
  }

  // ------------------------------------------------------------------ SLIDESHOW (retomar estado salvo)
  function syncSlideshowFromSettings() {
    const ss = (U.settings && U.settings.slideshow) || {};
    U.slideshow.mode = ss.mode === 'all' ? 'auto' : (ss.mode || 'auto');
    U.slideshow.interval = Math.max(5, Number(ss.interval) || 60);
    return ss;
  }
  async function resumeSlideshow() {
    const ss = U.settings && U.settings.slideshow;
    if (!ss || !ss.enabled) return;
    const items = await buildSlideshowPlaylist();
    if (!items.length) return;
    let order = items.slice();
    if (U.slideshow.mode === 'random') { for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } }
    else if (U.slideshow.mode === 'alpha') order.sort((a, b) => localeCmp(a.name, b.name));
    U.slideshow.order = order; U.slideshow.index = 0; U.slideshow.on = true;
    if (U.slideshow.timer) clearInterval(U.slideshow.timer);
    U.slideshow.timer = setInterval(() => slideshowNext(false), Math.max(5, U.slideshow.interval) * 1000);
    renderRightDisplay(); renderStatus();
  }

  // Divisórias arrastáveis dos painéis (largura máxima = 2x o padrão)
  function setupPanelResizers() {
    const bind = (resizerId, side) => {
      const el = $('#' + resizerId);
      if (!el || el.dataset.bound) return;
      el.dataset.bound = '1';
      el.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const st = U.settings || {};
        if (side === 'left' && (!st.showLeft || st.leftCollapsed)) return;
        if (side === 'right' && (!st.showRight || st.rightCollapsed)) return;
        e.preventDefault();
        const startX = e.clientX;
        const defW = side === 'left' ? 16.5 : 21;
        const startW = side === 'left' ? (Number(st.leftWidth) || defW) : (Number(st.rightWidth) || defW);
        const minW = side === 'left' ? 10 : 12;
        const maxW = defW * 2;
        const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        el.classList.add('active');
        document.body.classList.add('is-resizing');
        let nextW = startW;
        const onMove = (ev) => {
          const dx = (ev.clientX - startX) / remPx;
          nextW = side === 'left' ? startW + dx : startW - dx;
          nextW = Math.max(minW, Math.min(maxW, nextW));
          document.documentElement.style.setProperty(side === 'left' ? '--left-width' : '--right-width', nextW.toFixed(2) + 'rem');
        };
        const onUp = () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          el.classList.remove('active');
          document.body.classList.remove('is-resizing');
          const val = Math.round(nextW * 100) / 100;
          patchSettings(side === 'left' ? { leftWidth: val } : { rightWidth: val }, { silent: true }).catch((err) => toast(err.message || String(err), 'error'));
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
      el.addEventListener('dblclick', () => {
        const patch = side === 'left' ? { leftWidth: 16.5 } : { rightWidth: 21 };
        patchSettings(patch, { silent: true }).catch(() => {});
      });
    };
    bind('leftResizer', 'left');
    bind('rightResizer', 'right');
  }

  // ------------------------------------------------------------------ EVENTOS GLOBAIS
  function bindGlobalEvents() {
    const click = (id, fn) => { const el = $('#' + id); if (el) el.onclick = (e) => { e.preventDefault(); Promise.resolve(fn(e)).catch((err) => toast(err.message || String(err), 'error')); }; };
    // painéis: recolher/expandir e mostrar quando oculto (trilho de ícones)
    click('collapseLeftBtn', () => {
      const st = U.settings;
      if (!st.showLeft) return patchSettings({ showLeft: true, leftCollapsed: false });
      return patchSettings({ leftCollapsed: !st.leftCollapsed });
    });
    click('collapseRightBtn', () => {
      const st = U.settings;
      if (!st.showRight) return patchSettings({ showRight: true, rightCollapsed: false });
      return patchSettings({ rightCollapsed: !st.rightCollapsed });
    });
    document.addEventListener('click', (e) => {
      const b = e.target.closest('[data-expand-panel]');
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      const side = b.dataset.expandPanel;
      if (side === 'left') patchSettings({ showLeft: true, leftCollapsed: false }).catch((err) => toast(err.message || String(err), 'error'));
      else patchSettings({ showRight: true, rightCollapsed: false }).catch((err) => toast(err.message || String(err), 'error'));
    });
    // painel esquerdo / rodapé (Pasta, Template, Importar)
    click('addFolderSideBtn', addFolderDialog);
    click('exportTplBtn', exportTemplateDialog);
    click('importTplBtn', importTemplateDialog);
    // navegação (barra estilo navegador)
    click('backBtn', goBack);
    click('forwardBtn', goForward);
    click('downBtn', goDown);
    click('homeBtn', navigateHome);
    click('copyAddrBtn', () => { const addr = (U.view === 'files' || U.view === 'category') ? (U.dir || '') : ''; if (addr) return copyText(addr); toast('Nenhum diretório para copiar nesta tela', 'info'); });
    const addrAreaEl = $('#addrArea');
    const addrInputEl = $('#addrInput');
    const addrContextItems = () => [
      { label: 'Copiar caminho', icon: 'copy', action: () => copyText(U.dir || '') },
      { label: 'Abrir no gerenciador do sistema', icon: 'open', action: () => openExternal(U.dir || '') },
      { label: 'Atualizar', icon: 'refresh', action: () => reloadCurrent(true) },
    ];
    if (addrAreaEl) {
      addrAreaEl.addEventListener('click', (e) => {
        if (addrEdit.active) return;
        if (e.target.closest('#crumbFilterChip')) return;
        const crumb = e.target.closest('[data-crumb]');
        if (crumb) {
          const path = crumb.dataset.crumb;
          if (path) Promise.resolve(openFilesViewTo(path)).catch((err) => toast(err.message || String(err), 'error'));
          return;
        }
        if (!addrCanEdit()) return;
        e.preventDefault();
        startAddrEdit();
      });
      addrAreaEl.addEventListener('contextmenu', (e) => {
        if (addrEdit.active) return;
        const crumb = e.target.closest('[data-crumb]');
        const tailOrArea = e.target.closest('#addrTail') || e.target === addrAreaEl;
        if (!crumb && !tailOrArea) return;
        e.preventDefault();
        if (crumb) {
          showContext(e.clientX, e.clientY, addrContextItems().concat([
            { separator: true },
            { label: 'Personalizar ícone/rótulo desta pasta…', icon: 'edit', action: () => openCustomizeDialog({ key: 'folder.' + (U.dir || ''), label: baseName(U.dir || ''), icon: 'folder', kind: 'folder' }) },
          ]));
        } else {
          showContext(e.clientX, e.clientY, addrContextItems());
        }
      });
    }
    if (addrInputEl) {
      let composingAddr = false;
      addrInputEl.addEventListener('compositionstart', () => { composingAddr = true; });
      addrInputEl.addEventListener('compositionend', () => { composingAddr = false; });
      addrInputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !composingAddr) {
          e.preventDefault(); e.stopPropagation();
          submitAddrEdit();
        } else if (e.key === 'Escape') {
          e.preventDefault(); e.stopPropagation();
          stopAddrEdit();
        }
      });
      addrInputEl.addEventListener('blur', () => { if (addrEdit.active) stopAddrEdit(); });
    }
    click('newFolderBtn', newFolderDialog);
    click('refreshBtn', async () => { await loadLeftData(); await reloadCurrent(true); });
    click('viewToggleBtn', async () => { await patchSettings({ viewMode: U.settings.viewMode === 'list' ? 'grid' : 'list' }); renderStaticButtons(); renderContent(); });
    click('pasteBtn', pasteAction);
    click('copyBtn', () => clipboardAction('copy'));
    setupPanelResizers();

    bindTabsEvents();
    bindContentEvents();
    bindLeftEvents();
    bindMenuEvents();

    // modal
    const mc = $('#modalCloseBtn'); if (mc) mc.onclick = closeModal;
    const backdrop = $('#modalBackdrop');
    if (backdrop) backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });

    // fechar dropdown / menu de contexto ao clicar fora
    document.addEventListener('mousedown', (e) => {
      if (U.dropdown) {
        const el = U.dropdown.el, anchor = U.dropdown.anchor;
        const t = e.target;
        if (!el.contains(t) && !(anchor && anchor.contains(t)) && !(t && t.closest && t.closest('.dropdown-panel'))) closeDropdown();
      }
      if (U.ctx) {
        const cm = $('#contextMenu');
        const t = e.target;
        const inSub = t && t.closest ? t.closest('.context-menu.sub') : null;
        if ((!cm || !cm.contains(t)) && !inSub) closeContext();
      }
    }, true);
    window.addEventListener('blur', () => { closeDropdown(); closeContext(); });
    window.addEventListener('keydown', onGlobalKeyDown, true);

    // prévia: controles de mídia
    document.addEventListener('keydown', (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || '')) || e.target.isContentEditable) return;
      if ($('#modalBackdrop') && !$('#modalBackdrop').hidden) return;
      const stage = $('#previewStage');
      if (!stage) return;
      const videoOn = U.preview.kind === 'video' || U.preview.kind === 'audio';
      if (e.key === ' ' && videoOn && !e.altKey && !e.ctrlKey) {
        const rect = stage.getBoundingClientRect();
        const focusedInPreview = document.activeElement && (stage.contains(document.activeElement) || (document.getElementById('previewControlsWrap') || stage).contains(document.activeElement));
        if (U.preview.fs || focusedInPreview || document.activeElement === document.body) { e.preventDefault(); previewTogglePlay(); }
      }
      if (e.key === 'm' && videoOn && !e.altKey && !e.ctrlKey && U.preview.fs) { e.preventDefault(); previewToggleMute(); }
    });

    // prévia: hover mostra/oculta controles em tela cheia
    document.addEventListener('mousemove', (e) => {
      const stage = $('#previewStage');
      if (!stage || !U.preview.fs) return;
      const wrap = $('#previewControlsWrap');
      if (wrap) wrap.classList.toggle('visible', e.clientY > innerHeight - 130);
    });

    // fullscreen nativo: atualiza o ícone do botão
    document.addEventListener('fullscreenchange', () => {
      renderMenus();
    });
  }

  async function openFilesViewTo(path) {
    if (!path) return;
    return navigateTo(path);
  }

  // ------------------------------------------------------------------ TIMERS
  function startTimers() {
    if (U.timers.net) clearInterval(U.timers.net);
    U.timers.net = setInterval(() => { if (!document.hidden) loadNetwork().catch(() => {}); }, 8000);
    if (U.timers.storage) clearInterval(U.timers.storage);
    U.timers.storage = setInterval(() => { if (!document.hidden) pollStorages(); }, 10000);
    if (U.timers.pause) clearInterval(U.timers.pause);
    U.timers.pause = setInterval(() => { if (!document.hidden) checkPauseState(); }, 20000);
    if (U.timers.jobs) { clearInterval(U.timers.jobs); U.timers.jobs = null; }
    if (U.timers.update) clearInterval(U.timers.update);
    U.timers.update = setInterval(() => { if (!document.hidden) autoCheckUpdates(); }, 30 * 60 * 1000);
    loadJobs().then(() => { if (jobsRunning()) startJobsPolling(); }).catch(() => {});
  }

  // ------------------------------------------------------------------ INICIALIZAÇÃO
  async function init() {
    renderStaticButtons();
    try {
      U.app = await rpc('app.info');
      U.settings = U.app.settings;
      U.home = U.app.home || U.home;
      try { U.env = await rpc('env.detect'); } catch (_) { U.env = null; }
      U.themeIcons = (U.env && U.env.gnomeInfo && U.env.gnomeInfo.icons) || null;
    } catch (e) {
      $('#empty').hidden = false;
      $('#empty').innerHTML = '<div class="empty-icon">' + ic('info') + '</div><h2>Não foi possível conectar ao motor</h2><p>' + esc(e.message || String(e)) + '</p>';
      return;
    }
    syncSlideshowFromSettings();
    if (!U.netSig) U.netSig = null;
    // Todas as seções recolhíveis dos painéis esquerdo e direito iniciam recolhidas
    // a cada inicialização (não são persistidas entre execuções).
    U.sidebarSections = {};
    U.rightSections = {};
    bindGlobalEvents();
    renderChrome();
    await loadLeftData();
    await loadApplicationInfo().catch(() => {});
    let startDir = U.home;
    const last = U.settings.lastDir;
    if (last) {
      try { const probe = await rpc('dir.list', { path: last }); startDir = probe.path; } catch (_) {}
    }
    await loadDir(startDir);
    renderStaticButtons();
    updateBreadcrumbSelection = () => {};
    startTimers();
    resumeSlideshow().catch(() => {});
    // verificação automática de atualizações (respeita o intervalo/pausa/não atualizar)
    setTimeout(() => { autoCheckUpdates().catch(() => {}); }, 1200);
    // primeira verificação de pausa após alguns segundos
    setTimeout(() => { checkPauseState(); }, 4000);
    // revalida o diretório quando a janela volta ao foco e atualiza dispositivos
    window.addEventListener('focus', () => { if (U.view === 'files') loadDir(U.dir, true).catch(() => {}); pollStorages(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pollStorages(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
