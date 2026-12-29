// ISOLATED world (v2.3.0 · kravt_ · X-Analyzer).
// Saves Bookmark clicks instantaneously and shows only a tiny 2.2s non-blocking confirmation toast.
// Zero permanent floating overlay covering X.

const UI = globalThis.KravtUI;

function extractStatusInfo(article) {
  function parse(href) {
    if (!href) return null;
    const url = new URL(href, location.origin);
    if (!['https://x.com', 'https://twitter.com'].includes(url.origin)) return null;
    const m = url.pathname.match(/^\/(\w+)\/status\/(\d{1,22})(?:\/|$)/);
    if (m) return { screen_name: m[1], tweet_id: m[2] };
    const alt = url.pathname.match(/^\/i\/web\/status\/(\d{1,22})/);
    if (alt) return { screen_name: 'i', tweet_id: alt[1] };
    return null;
  }
  const own = parse(article?.getAttribute('data-href'));
  if (own) return own;
  const time = article?.querySelector('time[datetime]');
  const primary = parse(time?.closest('a[href]')?.href);
  if (primary) return primary;
  const detail = parse(location.href);
  if (detail && (!article || article.querySelector('[data-testid="tweetText"]')?.getAttribute('lang') != null)) {
    const matches = [...(article?.querySelectorAll('a[href*="/status/"]') || [])].some(a => parse(a.href)?.tweet_id === detail.tweet_id);
    if (matches || !time) return detail;
  }
  for (const a of article?.querySelectorAll('a[href*="/status/"]') || []) {
    if (a.closest('[data-testid="quoteTweet"]')) continue;
    const info = parse(a.href);
    if (info) return info;
  }
  return detail;
}

function extractVisibleUrls(article) {
  if (!article) return [];
  const urls = [];
  const seen = new Set();
  for (const a of article.querySelectorAll('a[href]')) {
    const href = a.href || '';
    const text = (a.textContent || '').trim();
    if (!/^https?:\/\//i.test(href)) continue;
    if (/^https?:\/\/(x\.com|twitter\.com)\//i.test(href)) continue;

    const hint = [a.title, a.getAttribute('aria-description'), a.getAttribute('data-expanded-url'), a.getAttribute('aria-label')].find(v => /^https?:\/\/\S+$/i.test(v));
    let expanded = hint || href;
    if (!hint && /^https?:\/\/t\.co\//i.test(href) && /^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}\//i.test(text) && !text.includes('…')) {
      expanded = text.startsWith('http') ? text : `https://${text}`;
    }
    if (!seen.has(expanded)) {
      seen.add(expanded);
      urls.push({ url: href, expanded_url: expanded, display_url: text || expanded });
    }
  }
  return urls;
}

function extractTweetFromArticle(article, capturedVia = 'instant_dom') {
  const info = extractStatusInfo(article);
  if (!info) return null;

  const textEl = article?.querySelector('[data-testid="tweetText"],[data-testid="postText"],[lang]:not(a)');
  const fullText = textEl ? textEl.innerText.trim() : (article?.getAttribute('aria-label') || article?.innerText || '').trim();
  const userNameEl = article?.querySelector('[data-testid="User-Name"]');
  const displayName = userNameEl ? (userNameEl.innerText.split('\n')[0] || '').trim() :
    [...(article?.querySelectorAll('a[href]') || [])].find(a => a.pathname === '/' + info.screen_name && a.innerText && !a.innerText.startsWith('@'))?.innerText.trim();
  const timeEl = article?.querySelector('time[datetime]');
  const photos = article
    ? [...article.querySelectorAll('img[src*="pbs.twimg.com/media/"]')].filter(img => img.closest(tweetSelector) === article).map((img) => ({
        type: 'photo',
        url: img.src,
        alt_text: img.alt || null,
      }))
    : [];
  const hasVideo = Boolean(article?.querySelector('video, [data-testid="videoPlayer"]'));

  return {
    tweet_id: info.tweet_id,
    status: 'available',
    captured_via: capturedVia,
    created_at: timeEl?.getAttribute('datetime') || null,
    full_text: fullText,
    folders: [],
    author: {
      screen_name: info.screen_name,
      name: displayName,
    },
    entities: {
      urls: extractVisibleUrls(article),
      hashtags: [],
      mentions: [],
    },
    media: hasVideo ? [...photos, { type: 'video', url: null, variants: [] }] : photos,
    quoted_tweet: null,
    card: null,
  };
}

const onHistory = () => /^\/i\/(?:bookmarks|history)(?:\/|$)/.test(location.pathname);
const byLabel = /^(bookmarks?|закладк[аи]|збережені|збережене|zakładki|lesezeichen|signets|guardados|elementos guardados|segnalibri|favoritos|ブックマーク)\b/i;
const marked = '[data-testid="removeBookmark"],[data-testid="unbookmark"],[data-testid="bookmark"][aria-pressed="true"],[aria-label="Remove Bookmark" i],[aria-label="Вилучити закладку" i],[aria-label="Видалити із закладок" i]';
const tweetSelector = 'article,[role="article"]';
const request = msg => chrome.runtime.sendMessage(msg).catch(() => null);
const post = data => window.postMessage({ source: 'bona-x-analyzer-content-v2', ...data }, location.origin);
const wanted = new Map();
const sent = new Set();
const scanned = new Set();
let manual = false, switched = false, hasTimeline = false, askedForDetails = false;
let scanTimer, scrollTimer, scrollCount = 0, lastPage = '';
let toastEl = null, toastTimer = null;

function showToast(text, isError = false, theme = 'bw') {
  if (document.hidden || !document.body) return;
  const norm = UI.normalizeTheme(theme);
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.id = 'kravt-x-analyzer-toast';
    Object.assign(toastEl.style, {
      position: 'fixed',
      bottom: '16px',
      left: '16px',
      zIndex: '2147483645',
      display: 'flex',
      alignItems: 'center',
      gap: '7px',
      padding: '6px 11px 6px 9px',
      font: "600 12px/1.2 'IBM Plex Sans', 'Segoe UI', system-ui, sans-serif",
      clipPath: 'polygon(0 0, 100% 0, 100% calc(100% - 7px), calc(100% - 7px) 100%, 0 100%)',
      boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
      pointerEvents: 'none',
      transition: 'opacity 160ms ease',
    });
    document.body.appendChild(toastEl);
  }
  const light = norm === 'light';
  toastEl.style.background = isError ? '#FD2634' : (light ? '#F7F6F2' : '#101010');
  toastEl.style.color = isError ? '#FFFFFF' : (light ? '#111111' : '#F7F6F2');
  toastEl.style.border = isError
    ? '1px solid #FD2634'
    : (norm === 'gradient' ? '1px solid rgba(255,107,33,0.55)' : (light ? '1px solid rgba(17,17,17,0.18)' : '1px solid rgba(255,255,255,0.18)'));
  toastEl.style.opacity = '1';

  const img = document.createElement('img');
  img.src = chrome.runtime.getURL(UI.mascotIconPath(norm));
  img.alt = '';
  img.style.width = '16px';
  img.style.height = '13px';
  img.style.display = 'block';
  const span = document.createElement('span');
  span.textContent = text;
  toastEl.replaceChildren(img, span);

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastEl) toastEl.style.opacity = '0';
  }, 2200);
}

function want(id) {
  if (!/^\d{1,22}$/.test(id)) return;
  wanted.set(id, Date.now());
  if (wanted.size > 30) wanted.delete(wanted.keys().next().value);
}

document.addEventListener('click', event => {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const button = event.target.closest('[data-testid="bookmark"],[aria-label="Bookmark" i],[aria-label="Add bookmark" i],[aria-label="Додати до закладок" i],[aria-label="Додати в закладки" i]');
  if (!button || button.matches(marked) || button.closest('nav')) return;
  const article = button.closest(tweetSelector);
  const bookmark = extractTweetFromArticle(article);
  if (!bookmark) return;
  want(bookmark.tweet_id);
  sent.delete(bookmark.tweet_id);
  request({ type: 'INSTANT_BOOKMARK', bookmark }).then(res => {
    const theme = res?.uiTheme || 'bw';
    if (res?.ok) showToast('✓ @' + bookmark.author.screen_name, false, theme);
    else showToast(res?.error || UI.getStrings(UI.detectLang()).refreshTab, true, theme);
  });
  post({ kind: 'lookup', id: bookmark.tweet_id });
}, true);

function maybeScroll(res) {
  if (!res?.scroll || !manual || !document.hidden || scrollCount >= 10) return;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    if (!manual || !document.hidden || !onHistory()) return;
    scrollCount++;
    const articles = document.querySelectorAll(tweetSelector);
    articles[articles.length - 1]?.scrollIntoView({ block: 'end' });
    window.scrollBy(0, Math.max(400, window.innerHeight * 0.75));
  }, 550);
}

window.addEventListener('message', async event => {
  if (event.source !== window || event.origin !== location.origin) return;
  const m = event.data;
  if (m?.source !== 'bona-x-analyzer-v2') return;
  if (m.kind === 'created') {
    if (!sent.has(m.id)) {
      want(m.id);
      request({ type: 'CREATED', id: m.id });
    }
  } else if (m.kind === 'tweet' && wanted.has(m.id) && !sent.has(m.id)) {
    if (Date.now() - wanted.get(m.id) > 30000) return;
    sent.add(m.id);
    if (sent.size > 80) sent.delete(sent.values().next().value);
    const res = await request({ type: 'TWEET', id: m.id, result: m.result });
    if (!res?.ok) sent.delete(m.id);
  } else if (m.kind === 'page') {
    const res = await request({ type: 'BOOKMARKS_PAGE', payload: m.payload, status: m.status, partial: m.partial });
    if (res?.ok && (res.fetched || res.received)) {
      hasTimeline = true;
      maybeScroll(res);
    }
  } else if (m.kind === 'failure') {
    request({ type: 'X_ERROR', status: m.status, code: m.code, message: m.message });
  }
});
post({ kind: 'ready' });

function scan() {
  scanTimer = null;
  if (!onHistory()) return;
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const bookmarks = tabs.find(t => byLabel.test((t.innerText || t.textContent).trim()) || t.getAttribute('href') === '/i/bookmarks');
  const selected = tabs.find(t => t.getAttribute('aria-selected') === 'true');
  if (bookmarks && selected && bookmarks !== selected) {
    if (manual && document.hidden && !switched && !hasTimeline) {
      switched = true;
      bookmarks.click();
    }
    scanned.clear();
    return;
  }
  if (hasTimeline) return;
  const rows = [];
  for (const article of document.querySelectorAll(tweetSelector)) {
    if (!article.querySelector(marked)) continue;
    const b = extractTweetFromArticle(article, 'bookmarks_dom');
    if (!b || scanned.has(b.tweet_id)) continue;
    scanned.add(b.tweet_id);
    rows.push(b);
    if (rows.length >= 20) break;
  }
  if (rows.length) {
    request({ type: 'DOM_BOOKMARKS_BATCH', bookmarks: rows, enrich: !askedForDetails }).then(maybeScroll);
    askedForDetails = true;
  }
}
const observer = new MutationObserver(scheduleScan);

function scheduleScan() {
  if (!scanTimer && onHistory()) scanTimer = setTimeout(scan, 420);
}

function route() {
  const key = location.pathname + location.search;
  if (key === lastPage) return;
  lastPage = key;
  observer.disconnect();
  clearTimeout(scanTimer);
  scanTimer = null;
  scanned.clear();
  hasTimeline = switched = askedForDetails = false;
  if (/^\/(?:i\/flow\/login|login)(\/|$)/.test(location.pathname)) {
    request({ type: 'PAGE_READY' }).then(r => {
      if (r?.manual) request({ type: 'X_ERROR', terminal: true, message: 'Увійди в X у цьому профілі Chrome' });
    });
  }
  if (!onHistory()) return;
  request({ type: 'PAGE_READY' }).then(r => { manual = !!r?.manual; scheduleScan(); });
  observer.observe(document, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['aria-selected', 'aria-pressed', 'aria-label', 'data-testid'] });
  scheduleScan();
}

window.navigation?.addEventListener('currententrychange', route);
window.addEventListener('popstate', route);
window.addEventListener('pageshow', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden) manual = false; });

route();

if (location.pathname === '/explore') {
  request({ type: 'PAGE_READY' }).then(r => {
    if (!r?.manual) return;
    let attempts = 0;
    const enter = () => {
      if (!document.hidden || location.pathname !== '/explore') return;
      const link = document.querySelector('a[href="/i/history"],a[href="/i/bookmarks"]');
      if (link) link.click();
      else if (++attempts < 10) setTimeout(enter, 350);
      else location.assign('/i/bookmarks');
    };
    setTimeout(enter, 1200);
  });
}
