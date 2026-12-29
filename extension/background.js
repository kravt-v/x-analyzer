import { parsePage, parseTweet } from './parser.js';

const HOST = 'com.bona.x_analyzer';
const URL_BOOKMARKS = 'https://x.com/i/bookmarks';
const idOk = id => typeof id === 'string' && /^\d{1,22}$/.test(id);
const isPage = url => /^https:\/\/(?:x|twitter)\.com\/i\/(?:bookmarks|history)(?:[/?#]|$)/.test(url || '');
const local = chrome.storage.local;
const now = () => new Date().toISOString();
let writer = Promise.resolve();
let job = null;
let starting = null;
let badgeTimer;
const upgrades = new Map();

// v1 cached session headers, pointers to retired operations and a permissive DNR rule.
// No extension-originated X traffic or auth/header access in v2.
async function initialize() {
  await local.remove(['creds', 'seenOps', 'trace', 'schemaTrace', 'queryId_Bookmarks', 'operation_Bookmarks',
    'features_Bookmarks', 'variables_Bookmarks', 'fieldToggles_Bookmarks', 'queryCapturedAt_Bookmarks']);
  await local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
}
chrome.runtime.onInstalled.addListener(initialize);
chrome.runtime.onStartup.addListener(initialize);
initialize().catch(console.warn);

function native(message) {
  return new Promise(resolve => {
    chrome.runtime.sendNativeMessage(HOST, message, response => {
      const error = chrome.runtime.lastError?.message;
      resolve(error || !response ? { ok: false, error: error || 'Приймач не відповів' } : response);
    });
  });
}
function badge(text, ok) {
  clearTimeout(badgeTimer);
  chrome.action.setBadgeBackgroundColor({ color: ok ? '#FF6B21' : '#FD2634' });
  chrome.action.setBadgeText({ text });
  badgeTimer = setTimeout(() => chrome.action.setBadgeText({ text: '' }), 3500);
}
function cleaned(text) {
  return String(text || '').replace(/(?:Bearer\s+|(?:ct0|auth_token|cookie|authorization|x-csrf-token)\s*[:=]\s*)[^\s,;]+/gi, '[приховано]')
    .replace(/[A-Za-z0-9_%=-]{55,}/g, '…').replace(/\s+/g, ' ').trim().slice(0, 200);
}
const PREF_KEYS = ['lastSync', 'recent', 'lastError', 'pending', 'uiTheme', 'uiLang', 'hudTheme', 'hudLang'];

async function getStatusSnapshot(includeNative = false) {
  const stored = await local.get(PREF_KEYS);
  const rawTheme = stored.uiTheme || stored.hudTheme || 'bw';
  const uiTheme = rawTheme === '12L' || rawTheme === 'gradient' ? 'gradient' : (rawTheme === 'light' ? 'light' : 'bw');
  return {
    uiTheme,
    uiLang: stored.uiLang || stored.hudLang || null,
    ...stored,
    uiTheme,
    busy: !!job,
    ...(includeNative ? { native: await native({ action: 'ping' }) } : {}),
  };
}

async function failure(text, via = 'X') {
  const result = { ok: false, error: cleaned(text), via, at: now() };
  await local.set({ lastError: result });
  badge('!', false);
  return result;
}
function serialize(task) {
  const next = writer.then(task, task);
  writer = next.catch(() => {});
  return next;
}
function mergeInto(map, b) {
  if (!idOk(b?.tweet_id)) return;
  if (map.get(b.tweet_id)?.captured_via !== 'graphql' || b.captured_via === 'graphql') map.set(b.tweet_id, b);
}

// Guard the native boundary. Only the isolated content script produces DOM objects.
function domTweet(b) {
  if (!idOk(b?.tweet_id)) throw Error('Некоректний ID поста');
  const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const link = v => /^https?:\/\//i.test(v) ? str(v, 4096) : null;
  const items = v => Array.isArray(v) ? v.slice(0, 40).filter(Boolean) : [];
  return {
    tweet_id: b.tweet_id, status: 'available', created_at: str(b.created_at, 60) || null,
    captured_via: b.captured_via === 'bookmarks_dom' ? 'bookmarks_dom' : 'instant_dom',
    full_text: str(b.full_text, 50000), folders: [],
    author: { screen_name: str(b.author?.screen_name, 32), name: str(b.author?.name, 128) },
    entities: { hashtags: [], mentions: [], urls: items(b.entities?.urls).map(u => ({
      url: link(u.url), expanded_url: link(u.expanded_url), display_url: str(u.display_url, 500),
    })) },
    media: items(b.media).map(m => m.type === 'video' ? { type: 'video', url: null, variants: [] }
      : { type: 'photo', url: link(m.url), alt_text: str(m.alt_text, 4000) }),
  };
}

function save(bookmarks, via, detail = '') {
  return serialize(async () => {
    const { pending = [], recent = [] } = await local.get(['pending', 'recent']);
    const batch = new Map();
    for (const b of [...pending, ...bookmarks]) mergeInto(batch, b);
    const all = [...batch.values()];
    if (!all.length && via === 'retry') return null;
    if (all.length) await local.set({ pending: all });
    const res = await native(all.length ? { action: 'save_bookmarks', bookmarks: all } : { action: 'ping' });
    if (!res.ok) return failure('Локальний приймач — ' + res.error, 'native');
    const fresh = new Map();
    for (const b of [...bookmarks, ...all]) {
      if (!fresh.has(b.tweet_id)) fresh.set(b.tweet_id, {
        tweet_id: b.tweet_id, author: b.author?.screen_name || 'X',
        preview: String(b.full_text || '').replace(/\s+/g, ' ').slice(0, 100),
      });
    }
    for (const prev of recent) if (!fresh.has(prev.tweet_id)) fresh.set(prev.tweet_id, prev);
    const lastSync = {
      ok: true, via, at: now(), fetched: bookmarks.length || (via === 'retry' ? all.length : 0),
      added: res.added || 0, updated: res.updated || 0, total: res.total ?? res.queue_count,
      rich: bookmarks.filter(b => b.captured_via === 'graphql').length, detail: cleaned(detail),
    };
    await local.set({ recent: [...fresh.values()].slice(0, 6), pending: [], lastSync });
    badge(lastSync.added ? '+' + lastSync.added : '✓', true);
    const { uiTheme = 'bw' } = await local.get(['uiTheme']);
    return { ...lastSync, uiTheme };
  });
}

// The tab belongs to one short-lived sync. Never commandeer or close the user's tabs.
async function finish(sync, detail = '') {
  if (job !== sync || sync.finishing) return;
  sync.finishing = true;
  clearTimeout(sync.timer);
  clearTimeout(sync.settle);
  try {
    const rows = [...sync.rows.values()].slice(0, 20);
    const error = sync.error || (!rows.length && !sync.valid ? detail || 'X не віддав стрічку закладок' : '');
    if (error) await failure(error);
    const result = rows.length || sync.valid
      ? await save(rows, 'sync', [error, detail].filter(Boolean).join(' · '))
      : { ok: false, error };
    sync.resolve(result);
  } catch (e) {
    sync.resolve(await failure(e.message));
  } finally {
    job = null;
    try {
      const tab = await chrome.tabs.get(sync.id);
      const url = tab.url || tab.pendingUrl;
      if (!sync.touched && !tab.active && (isPage(url) || url === 'https://x.com/explore')) await chrome.tabs.remove(sync.id);
    } catch { /* already closed */ }
  }
}
function syncNow() {
  if (job) return job.promise;
  if (starting) return starting;
  starting = (async () => {
    const tab = await chrome.tabs.create({ active: false, url: 'https://x.com/explore' });
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const sync = { id: tab.id, rows: new Map(), valid: false, promise, resolve, pages: 0 };
    job = sync;
    starting = null;
    sync.timer = setTimeout(() => finish(sync, 'Ліміт часу очікування X (22 с)'), 22000);
    return promise;
  })().catch(e => { starting = null; return failure(e.message); });
  return starting;
}
chrome.tabs.onActivated.addListener(({ tabId }) => {
  if (job?.id === tabId) job.touched = true;
});
chrome.tabs.onRemoved.addListener(id => {
  if (job?.id === id) finish(job, 'Вкладку закрито до завершення');
});
function appendPage(sync, rows, page = null) {
  if (sync.finishing) return { ok: true };
  for (const b of rows) {
    if (sync.rows.size < 20 || sync.rows.has(b.tweet_id)) mergeInto(sync.rows, b);
  }
  clearTimeout(sync.settle);
  if (page) {
    sync.valid = true;
    sync.pages++;
    if (page.unknown) sync.error = 'Частину елементів X не вдалося прочитати';
  }
  if ((sync.rows.size >= 20 && sync.valid) || (page && !page.more) || sync.pages >= 4) {
    finish(sync, page?.unavailable ? 'Недоступних постів ' + page.unavailable : '');
    return { ok: true, received: rows.length };
  }
  const wait = sync.valid ? 4000 : 5500;
  sync.settle = setTimeout(() => finish(sync, sync.valid ? 'X більше не додав постів' : 'Лише видимі пости (DOM)'), wait);
  return { ok: true, received: rows.length, scroll: !sync.touched && sync.rows.size < 20 };
}

function scheduleUpgrade(id) {
  if (!idOk(id) || upgrades.has(id)) return;
  const timer = setTimeout(() => {
    upgrades.delete(id);
    syncNow().catch(console.warn);
  }, 1800);
  upgrades.set(id, timer);
}
function upgraded(id) {
  clearTimeout(upgrades.get(id));
  upgrades.delete(id);
}

async function handle(msg, sender) {
  const panel = sender.url === chrome.runtime.getURL('popup.html');
  const xPage = sender.frameId === 0 && !!sender.tab && /^https:\/\/(?:x|twitter)\.com\//.test(sender.url || '');
  if (panel || xPage) {
    if (msg.type === 'GET_STATUS') {
      const { pending } = await local.get(['pending']);
      if (pending?.length) await save([], 'retry');
      return getStatusSnapshot(true);
    }
    if (msg.type === 'SYNC_NOW') return syncNow();
    if (msg.type === 'OPEN_BOOKMARKS') {
      await chrome.tabs.create({ url: URL_BOOKMARKS, active: true });
      return { ok: true };
    }
    if (msg.type === 'SET_PREFS') {
      const patch = {};
      if (['bw', 'gradient', 'light'].includes(msg.uiTheme)) patch.uiTheme = msg.uiTheme;
      if (['uk', 'en', 'ru'].includes(msg.uiLang)) patch.uiLang = msg.uiLang;
      if (Object.keys(patch).length) await local.set(patch);
      return { ok: true, ...patch };
    }
  }
  if (!xPage) {
    return { ok: false, error: 'Невідоме джерело' };
  }
  const sync = job?.id === sender.tab.id ? job : null;
  switch (msg.type) {
    case 'PAGE_READY':
      return { manual: !!sync && !sync.touched };
    case 'INSTANT_BOOKMARK': {
      const b = domTweet(msg.bookmark);
      scheduleUpgrade(b.tweet_id);
      return save([b], 'click');
    }
    case 'CREATED':
      scheduleUpgrade(msg.id);
      return { ok: true };
    case 'TWEET': {
      const b = parseTweet(msg.result);
      if (!b || b.tweet_id !== msg.id) return { ok: false };
      upgraded(b.tweet_id);
      return save([b], 'tweet');
    }
    case 'DOM_BOOKMARKS_BATCH': {
      if (!isPage(sender.url) || !Array.isArray(msg.bookmarks)) return { ok: false };
      const rows = msg.bookmarks.slice(0, 20).map(domTweet);
      if (sync) return appendPage(sync, rows);
      if (msg.enrich && rows.length) scheduleUpgrade(rows[0].tweet_id);
      return save(rows, 'dom', 'Лише видимі пости (DOM)');
    }
    case 'BOOKMARKS_PAGE': {
      let page;
      try { page = parsePage(msg.payload); }
      catch (err) {
        const error = 'X HTTP ' + Number(msg.status) + ' · ' + err.message;
        if (sync) sync.error = error;
        return failure(error);
      }
      for (const b of page.tweets) upgraded(b.tweet_id);
      if (!page.tweets.length && page.more && !sync?.rows.size) return { ok: true, received: 0 };
      if (sync) return appendPage(sync, page.tweets, page);
      return save(page.tweets, 'auto', page.unknown || msg.partial ? 'Неповна відповідь X' : '');
    }
    case 'X_ERROR': {
      const error = cleaned((msg.status ? 'X HTTP ' + Number(msg.status) : 'X') +
        (msg.code ? ' · GraphQL ' + Number(msg.code) : '') + ' · ' + (msg.message || 'Помилка мережі'));
      if (sync) {
        sync.error = error;
        if ([401, 403, 429].includes(msg.status) || msg.terminal) finish(sync);
      }
      return failure(error);
    }
    default: return { ok: false, error: 'Невідома подія' };
  }
}
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  handle(msg || {}, sender).catch(e => failure(e.message)).then(respond, e => respond({ ok: false, error: e.message }));
  return true;
});
