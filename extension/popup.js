const UI = globalThis.KravtUI;
const el = id => document.getElementById(id);
const syncBtn = el('sync-btn');
const call = (type, extra = {}) => chrome.runtime.sendMessage({ type, ...extra });

if (chrome?.runtime?.getManifest) {
  el('version').textContent = 'v' + chrome.runtime.getManifest().version;
}

const state = {
  busy: false,
  nativeOk: null,
  queueCount: null,
  lastSync: null,
  lastError: null,
  pending: [],
  uiTheme: 'bw',
  uiLang: UI.detectLang(),
  transientMsg: '',
};

function render() {
  const t = UI.getStrings(state.uiLang);
  document.documentElement.lang = state.uiLang;
  document.documentElement.setAttribute('data-theme', state.uiTheme);
  el('mascot-img').src = UI.mascotIconPath(state.uiTheme);

  const dot = el('native-dot');
  if (state.nativeOk === true) {
    dot.className = 'dot ok';
    el('native-status').textContent = t.active;
  } else if (state.nativeOk === false) {
    dot.className = 'dot err';
    el('native-status').textContent = t.offline;
  } else {
    dot.className = 'dot';
    el('native-status').textContent = t.checking;
  }

  const count = state.queueCount ?? state.lastSync?.total;
  el('saved-line').textContent = count != null ? UI.formatSavedCount(count, state.uiLang) : '—';

  syncBtn.textContent = state.busy ? t.syncing : t.sync;
  syncBtn.disabled = state.busy;
  el('open-btn').textContent = t.bookmarks;

  el('copy-time').textContent = state.transientMsg || UI.formatRelativeTime(state.lastSync?.at, state.uiLang);

  const errs = [];
  if (state.pending?.length) errs.push(t.pending(state.pending.length));
  if (state.lastError && (!state.lastSync || state.lastError.at >= state.lastSync.at)) {
    errs.push(state.lastError.error);
  }
  el('problem').textContent = errs.join(' · ');

  el('lbl-theme').textContent = t.themeRow;
  const themeLabels = { bw: t.themeBW, gradient: t.themeGradient, light: t.themeLight };
  for (const b of el('theme-seg').querySelectorAll('button')) {
    const val = b.dataset.theme;
    b.textContent = themeLabels[val] || val;
    b.classList.toggle('active', val === state.uiTheme);
  }

  el('lbl-lang').textContent = t.langRow;
  for (const b of el('lang-seg').querySelectorAll('button')) {
    b.classList.toggle('active', b.dataset.lang === state.uiLang);
  }
}

function applySnapshot(snap) {
  if (!snap) return;
  if ('lastSync' in snap) state.lastSync = snap.lastSync || null;
  if ('lastError' in snap) state.lastError = snap.lastError || null;
  if ('pending' in snap) state.pending = snap.pending || [];
  if (snap.uiTheme || snap.hudTheme) state.uiTheme = UI.normalizeTheme(snap.uiTheme || snap.hudTheme);
  if (snap.uiLang || snap.hudLang) state.uiLang = snap.uiLang || snap.hudLang;
  if (snap.native) {
    state.nativeOk = !!snap.native.ok;
    if (snap.native.queue_count != null) state.queueCount = snap.native.queue_count;
    if (!snap.native.ok && snap.native.error) {
      state.lastError = { error: snap.native.error, via: 'native', at: new Date().toISOString() };
    }
  } else if (state.lastSync?.ok) {
    state.nativeOk = true;
    if (state.lastSync.total != null) state.queueCount = state.lastSync.total;
  } else if (state.lastError?.via === 'native') {
    state.nativeOk = false;
  }
  render();
}

function showProblem(e) {
  el('problem').textContent = e?.message || String(e);
}

async function refreshFromStorage() {
  const keys = ['lastSync', 'lastError', 'pending', 'uiTheme', 'uiLang', 'hudTheme', 'hudLang'];
  applySnapshot(await chrome.storage.local.get(keys));
}

syncBtn.addEventListener('click', async () => {
  const t = UI.getStrings(state.uiLang);
  state.busy = true;
  state.transientMsg = t.syncing;
  render();
  try {
    const r = await call('SYNC_NOW');
    state.busy = false;
    if (r?.ok) {
      state.transientMsg = t.syncedNote(r.fetched, r.added);
      setTimeout(() => { state.transientMsg = ''; render(); }, 3200);
    } else {
      state.transientMsg = r?.error || t.noResp;
    }
    await refreshFromStorage();
  } catch (e) {
    state.busy = false;
    state.transientMsg = e.message;
    render();
  }
});

el('open-btn').addEventListener('click', () => call('OPEN_BOOKMARKS').catch(showProblem));

el('theme-seg').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-theme]');
  if (!btn) return;
  state.uiTheme = btn.dataset.theme;
  render();
  await call('SET_PREFS', { uiTheme: state.uiTheme }).catch(showProblem);
});

el('lang-seg').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-lang]');
  if (!btn) return;
  state.uiLang = btn.dataset.lang;
  render();
  await call('SET_PREFS', { uiLang: state.uiLang }).catch(showProblem);
});

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local') refreshFromStorage().catch(showProblem);
});

// Support preview query parameters (?demo=1&theme=gradient&lang=en&count=5) for crisp showcase renders
const qs = new URLSearchParams(location.search);
if (qs.get('demo') === '1') {
  applySnapshot({
    native: { ok: true, queue_count: Number(qs.get('count') || 12) },
    lastSync: { ok: true, at: new Date(Date.now() - 2 * 3600 * 1000).toISOString(), total: Number(qs.get('count') || 12) },
    uiTheme: qs.get('theme') || 'bw',
    uiLang: qs.get('lang') || 'en',
  });
} else {
  if (chrome?.runtime?.sendMessage) {
    call('GET_STATUS').then(applySnapshot).catch(showProblem);
  } else {
    render();
  }
  requestAnimationFrame(() => document.documentElement.classList.remove('preload'));
}
