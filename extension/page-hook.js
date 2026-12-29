// MAIN world. Observe the site's own responses. No requests, cookies or headers.
(() => {
  if (window.__bonaXAnalyzerHooked) return;
  window.__bonaXAnalyzerHooked = true;
  const source = 'bona-x-analyzer-v2';
  const recent = new Map();
  const waiting = new Map();
  const backlog = [];
  let ready = false;
  const idOk = id => typeof id === 'string' && /^\d{1,22}$/.test(id);
  const historyPage = () => /^\/i\/(history|bookmarks)(\/|$)/.test(location.pathname);
  function emit(msg) {
    if (ready) window.postMessage({ source, ...msg }, location.origin);
    else {
      backlog.push(msg);
      if (backlog.length > 10) backlog.shift();
    }
  }
  function lookup(id) {
    if (!idOk(id)) return;
    if (recent.has(id)) {
      waiting.delete(id);
      emit({ kind: 'tweet', id, result: recent.get(id) });
    } else {
      waiting.set(id, Date.now());
      if (waiting.size > 20) waiting.delete(waiting.keys().next().value);
    }
  }
  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== location.origin || e.data?.source !== 'bona-x-analyzer-content-v2') return;
    if (e.data.kind === 'ready') {
      ready = true;
      for (const msg of backlog.splice(0)) emit(msg);
    } else if (e.data.kind === 'lookup') lookup(e.data.id);
  });

  // Keep a small page-local cache. Only send a matching tweet on a bookmark event.
  function remember(data) {
    const stack = [data];
    let budget = 12000;
    while (stack.length && budget-- > 0) {
      const obj = stack.pop();
      if (!obj || typeof obj !== 'object') continue;
      const id = obj.rest_id || obj.legacy?.id_str;
      if (idOk(id) && (obj.details?.full_text != null || obj.legacy?.full_text != null || obj.legacy?.extended_entities)) {
        recent.delete(id);
        recent.set(id, obj);
        if (recent.size > 160) recent.delete(recent.keys().next().value);
        if (Date.now() - waiting.get(id) < 30000) lookup(id);
        continue;
      }
      for (const value of Object.values(obj)) if (value && typeof value === 'object') stack.push(value);
    }
  }
  function inspect(raw) {
    try {
      const u = new URL(raw, location.origin);
      if (!['https://x.com', 'https://api.x.com', 'https://twitter.com', 'https://api.twitter.com'].includes(u.origin)) return;
      const op = u.pathname.match(/\/graphql\/[^/]+\/([A-Za-z0-9_]+)\/?$/)?.[1];
      if (!op) return;
      if (op === 'CreateBookmark') return { create: true, op };
      if (/folder|collection|deletebookmark|bookmarksearch/i.test(op)) return;
      const timeline = /^(Bookmarks|BookmarkTimeline|BookmarksTimeline|UserBookmarks)$/i.test(op);
      if (timeline || historyPage() || /Timeline|TweetDetail|TweetResult|UserTweets|HomeLatest|UserMedia|Likes|ListLatest|CommunityTweets/i.test(op)) {
        return { timeline, op };
      }
    } catch { /* unrelated request */ }
  }
  function createdId(body) {
    try {
      const v = (typeof body === 'string' ? JSON.parse(body) : body)?.variables;
      const id = (typeof v === 'string' ? JSON.parse(v) : v)?.tweet_id;
      return idOk(id) ? id : null;
    } catch { return null; }
  }
  function consume(info, status, raw, id) {
    const ok = status >= 200 && status < 300;
    let payload = raw;
    if (typeof raw === 'string') {
      try { payload = JSON.parse(raw); } catch { payload = null; }
    }
    const error = payload?.errors?.[0];
    const message = error?.message || payload?.message ||
      (!ok && typeof raw === 'string' && !raw.trimStart().startsWith('<') ? raw.slice(0, 180) : '');
    if (info.create) {
      if (!ok || error || !payload?.data) {
        emit({ kind: 'failure', op: info.op, status, code: error?.code, message: message || 'X не підтвердив закладку' });
      } else if (id) {
        emit({ kind: 'created', id });
        lookup(id);
      }
      return;
    }
    const data = payload?.data;
    const key = Object.keys(data || {}).find(k => /^bookmarks?_(?:timeline|timeline_v\d+)$/.test(k));
    if (info.timeline || key) {
      if (!ok || error || !key) {
        emit({ kind: 'failure', op: info.op, status, code: error?.code, message: message || 'Невідомий формат відповіді X' });
        if (!key || !ok) return;
      }
      // Never pass headers, request URLs, or unrelated timeline data across worlds.
      emit({ kind: 'page', status, op: info.op, partial: !!error, payload: { data: { [key]: data[key] } } });
    }
    if (ok && data) remember(data);
  }

  const requests = new WeakMap();
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    requests.set(this, inspect(url));
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function(body) {
    const info = requests.get(this);
    if (info) {
      const id = info.create && createdId(body);
      this.addEventListener('loadend', () => {
        try {
          if (this.response instanceof Blob) this.response.text().then(text => consume(info, this.status, text, id)).catch(() => {});
          else consume(info, this.status, this.response, id);
        } catch { /* observation must never interfere with X */ }
      }, { once: true });
    }
    return send.apply(this, arguments);
  };
  const fetch = window.fetch;
  window.fetch = function(input, init) {
    const info = inspect(input?.url ?? input);
    let id = null;
    if (info?.create) {
      id = createdId(init?.body);
      if (!id && input instanceof Request) {
        try { id = input.clone().text().then(createdId, () => null); } catch { /* consumed body */ }
      }
    }
    const pending = fetch.apply(this, arguments);
    if (info) pending.then(async res => {
      const text = await res.clone().text();
      consume(info, res.status, text, await id);
    }, () => consume(info, 0, null)).catch(() => {});
    return pending;
  };
})();
