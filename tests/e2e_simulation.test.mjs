/**
 * 3-pass end-to-end integration test executing the REAL v2.0.x extension/background.js
 * wired directly to the REAL Windows Native Messaging binary host (native-host/host.cmd)
 * and REAL ingest.mjs on disk.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HOST_CMD = path.join(ROOT, 'native-host', 'host.cmd');

function invokeRealNativeHost(msg, queuePath) {
  return new Promise((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/c', HOST_CMD], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, X_ANALYZER_QUEUE_PATH: queuePath },
    });
    const payload = Buffer.from(JSON.stringify(msg), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);

    let out = Buffer.alloc(0);
    let err = '';
    child.stdout.on('data', (d) => { out = Buffer.concat([out, d]); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 || out.length < 4) {
        return reject(new Error(`host.cmd failed (${code}): ${err}`));
      }
      const len = out.readUInt32LE(0);
      resolve(JSON.parse(out.subarray(4, 4 + len).toString('utf8')));
    });
    child.stdin.write(Buffer.concat([header, payload]));
    child.stdin.end();
  });
}

function makeModernGraphQLPage(tweetId, text, repoUrl) {
  return {
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [
            {
              type: 'TimelineAddEntries',
              entries: [
                {
                  entryId: `tweet-${tweetId}`,
                  sortIndex: String(Number(tweetId) * 10),
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: String(tweetId),
                          core: {
                            user_results: {
                              result: {
                                rest_id: '777',
                                core: { screen_name: 'e2e_author', name: 'E2E Author' },
                              },
                            },
                          },
                          details: { full_text: text, lang: 'en' },
                          counts: { like_count: 42, bookmark_count: 15 },
                          url_entities: repoUrl
                            ? [{ url: 'https://t.co/demo', expanded_url: repoUrl, display_url: repoUrl }]
                            : [],
                          media_entities2: [
                            {
                              media_info: {
                                __typename: 'ApiVideo',
                                duration_millis: 12000,
                                preview_image: { original_img_url: 'https://pbs.twimg.com/thumb.jpg' },
                                variants: [
                                  { bit_rate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/high.mp4' },
                                ],
                              },
                            },
                          ],
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    },
  };
}

test('3-pass E2E simulation of v2 extension/background.js + real host.cmd + ingest.mjs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xan-e2e-v2-'));
  const qPath = path.join(tmpDir, 'bookmarks_live.json');
  const activeTimers = new Set();
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const id = origSetTimeout(() => {
      activeTimers.delete(id);
      fn(...rest);
    }, ms);
    activeTimers.add(id);
    return id;
  };

  const store = { creds: { stale: true }, queryId_Bookmarks: 'OLD_V1' };
  let messageListener = null;
  const createdTabs = [];
  const removedTabs = [];
  const hudUpdates = [];
  let nextTabId = 100;

  globalThis.chrome = {
    runtime: {
      id: 'lplngikojinmbfdbbbajgbemagcanefk',
      lastError: null,
      getURL: (p) => `chrome-extension://lplngikojinmbfdbbbajgbemagcanefk/${p}`,
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (fn) => { messageListener = fn; } },
      sendNativeMessage: (_host, msg, cb) => {
        invokeRealNativeHost(msg, qPath)
          .then((res) => { globalThis.chrome.runtime.lastError = null; cb(res); })
          .catch((e) => { globalThis.chrome.runtime.lastError = { message: e.message }; cb(undefined); });
      },
    },
    storage: {
      local: {
        setAccessLevel: async () => {},
        get: async (keys) => {
          const out = {};
          for (const k of keys) if (k in store) out[k] = structuredClone(store[k]);
          return out;
        },
        set: async (obj) => {
          for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v);
        },
        remove: async (keys) => {
          for (const k of keys) delete store[k];
        },
      },
    },
    action: {
      setBadgeText: () => {},
      setBadgeBackgroundColor: () => {},
    },
    tabs: {
      create: async (opts) => {
        const tab = { id: nextTabId++, active: !!opts.active, url: opts.url };
        createdTabs.push(tab);
        return tab;
      },
      get: async (id) => {
        const tab = createdTabs.find((t) => t.id === id);
        if (!tab) throw new Error('No tab');
        return tab;
      },
      remove: async (id) => { removedTabs.push(id); },
      query: async () => [{ id: 50, url: 'https://x.com/home' }],
      sendMessage: async (tabId, msg) => { hudUpdates.push({ tabId, msg }); },
      onActivated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
    },
  };

  const panelSender = { url: 'chrome-extension://lplngikojinmbfdbbbajgbemagcanefk/popup.html' };
  const xSender = (tabId = 50, url = 'https://x.com/home') => ({ frameId: 0, tab: { id: tabId }, url });
  const sendMsg = (msg, sender) => new Promise((resolve) => messageListener(msg, sender, resolve));

  try {
    await import('../extension/background.js?e2e_v2=' + Date.now());
    await new Promise((r) => origSetTimeout(r, 30));

    assert.equal('creds' in store, false, 'v2 initialize() must purge legacy v1 creds');
    assert.equal('queryId_Bookmarks' in store, false, 'v2 initialize() must purge legacy v1 queryId');

    // Verify theme & language preferences persist cleanly
    const prefRes = await sendMsg({ type: 'SET_PREFS', uiTheme: 'gradient', uiLang: 'en' }, panelSender);
    assert.equal(prefRes.ok, true);
    const st = await sendMsg({ type: 'GET_STATUS' }, panelSender);
    assert.equal(st.native.ok, true);
    assert.equal(st.uiTheme, 'gradient');
    assert.equal(st.uiLang, 'en');

    // --- PASS 1: Instant Bookmark click on X -> saved immediately via real host.cmd ---
    const clickRes = await sendMsg(
      {
        type: 'INSTANT_BOOKMARK',
        bookmark: {
          tweet_id: '2137700136667049991',
          captured_via: 'instant_dom',
          full_text: 'Instant click preview',
          author: { screen_name: 'e2e_author', name: 'E2E Author' },
          entities: { urls: [], hashtags: [], mentions: [] },
          media: [],
        },
      },
      xSender(50, 'https://x.com/e2e_author/status/2137700136667049991')
    );
    assert.equal(clickRes.ok, true);
    assert.equal(clickRes.added, 1);

    // --- PASS 2: Passive TWEET enrichment from page-hook.js upgrades DOM stub with media_entities2 MP4 + GitHub URL ---
    const fullTweet = makeModernGraphQLPage(
      '2137700136667049991',
      'Full upgraded text with repo',
      'https://github.com/Leonxlnx/taste-skill'
    ).data.bookmark_timeline_v2.timeline.instructions[0].entries[0].content.itemContent.tweet_results.result;

    const enrichRes = await sendMsg(
      { type: 'TWEET', id: '2137700136667049991', result: fullTweet },
      xSender(50, 'https://x.com/e2e_author/status/2137700136667049991')
    );
    assert.equal(enrichRes.ok, true);
    assert.equal(enrichRes.updated, 1);

    // --- PASS 3: SYNC_NOW from Side Panel -> background tab (active: false), receives BOOKMARKS_PAGE, closes own tab ---
    const syncPromise = sendMsg({ type: 'SYNC_NOW' }, panelSender);
    await new Promise((r) => origSetTimeout(r, 40));

    assert.equal(createdTabs.length, 1);
    assert.equal(createdTabs[0].active, false, 'Temporary sync tab MUST be active: false');
    const tempTabId = createdTabs[0].id;
    createdTabs[0].url = 'https://x.com/i/history';

    const pageRes = await sendMsg(
      {
        type: 'BOOKMARKS_PAGE',
        status: 200,
        payload: makeModernGraphQLPage('2137700136667049992', 'Phone bookmark synced cleanly', 'https://github.com/mksglu/context-mode'),
      },
      xSender(tempTabId, 'https://x.com/i/history')
    );
    assert.equal(pageRes.ok, true);

    const syncResult = await syncPromise;
    assert.equal(syncResult.ok, true);
    assert.equal(syncResult.added, 1);
    assert.equal(syncResult.total, 2);
    assert.deepEqual(removedTabs, [tempTabId], 'Temporary sync tab must be closed automatically');

    // Verify queue/bookmarks_live.json has clean media + Snowflake created_at + GitHub URLs
    const diskQueue = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    assert.equal(diskQueue.bookmarks.length, 2);
    for (const bm of diskQueue.bookmarks) {
      assert.equal(bm.captured_via, 'graphql');
      assert.equal(bm.media[0].type, 'video');
      assert.equal(bm.media[0].variants[0].url, 'https://video.twimg.com/high.mp4');
      assert.ok(bm.created_at, 'created_at must be populated');
    }

    // Verify ingest.mjs picks up both new bookmarks with videos & GitHub repos (isolated work dir)
    const stateSrc = path.join(ROOT, 'state.json');
    if (fs.existsSync(stateSrc)) fs.copyFileSync(stateSrc, path.join(tmpDir, 'state.json'));
    const ingestRun = spawnSync(process.execPath, [path.join(ROOT, 'ingest.mjs'), '--no-github'], {
      encoding: 'utf8',
      env: { ...process.env, X_ANALYZER_QUEUE_PATH: qPath, X_ANALYZER_WORK_DIR: tmpDir },
    });
    assert.equal(ingestRun.status, 0, ingestRun.stderr || ingestRun.stdout);
    assert.match(ingestRun.stdout, /New: 2 \| Batch prepared: 2/);
  } finally {
    for (const id of activeTimers) clearTimeout(id);
    globalThis.setTimeout = origSetTimeout;
    delete globalThis.chrome;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
