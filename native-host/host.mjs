#!/usr/bin/env node
/**
 * Chrome Native Messaging Host for X-Analyzer (`com.bona.x_analyzer`).
 * Zero background footprint: Chrome spawns this process only on demand
 * when a bookmark is captured or synced, then it writes to queue/bookmarks_live.json
 * and exits immediately (0 MB RAM / 0% CPU when idle).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const QUEUE_DIR = path.join(ROOT_DIR, 'queue');
const QUEUE_PATH = process.env.X_ANALYZER_QUEUE_PATH
  ? path.resolve(process.env.X_ANALYZER_QUEUE_PATH)
  : path.join(QUEUE_DIR, 'bookmarks_live.json');
const LOG_PATH = path.join(__dirname, 'host.log');

fs.mkdirSync(path.dirname(QUEUE_PATH), { recursive: true });

function appendLog(line) {
  try {
    fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    // Ignore log errors
  }
}

function loadQueue() {
  if (!fs.existsSync(QUEUE_PATH)) {
    return {
      schema_version: 1,
      updated_at: null,
      bookmarks: [],
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(QUEUE_PATH, 'utf8').replace(/^\uFEFF/, ''));
    return {
      schema_version: 1,
      updated_at: raw.updated_at || null,
      bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks : [],
    };
  } catch (err) {
    appendLog(`Queue read error: ${err.message}`);
    return { schema_version: 1, updated_at: null, bookmarks: [] };
  }
}

function saveQueue(data) {
  const tmp = `${QUEUE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, QUEUE_PATH);
}

function cleanMediaList(media) {
  if (!Array.isArray(media)) return [];
  return media.filter(
    (m) => m && typeof m === 'object' && (typeof m.type === 'string' || typeof m.url === 'string' || m.variants?.length)
  );
}

function richnessScore(bm) {
  let score = 0;
  const media = cleanMediaList(bm.media);
  if (bm.captured_via === 'graphql') score += 50;
  if (bm.entities?.urls?.length) score += 15;
  if (media.some((m) => m.variants?.length)) score += 20;
  if (media.length) score += 5;
  if (bm.created_at) score += 3;
  if (bm.full_text) score += Math.min(10, Math.floor(bm.full_text.length / 80));
  if (bm.quoted_tweet?.full_text) score += 5;
  return score;
}

function mergeBookmark(existing, incoming, nowIso) {
  const existingScore = richnessScore(existing);
  const incomingScore = richnessScore(incoming);
  const primary = incomingScore >= existingScore ? incoming : existing;
  const secondary = incomingScore >= existingScore ? existing : incoming;
  const primaryMedia = cleanMediaList(primary.media);
  const secondaryMedia = cleanMediaList(secondary.media);

  return {
    ...secondary,
    ...primary,
    tweet_id: String(primary.tweet_id || secondary.tweet_id),
    status: primary.status || secondary.status || 'available',
    created_at: primary.created_at || secondary.created_at || null,
    first_captured_at: existing.first_captured_at || nowIso,
    last_captured_at: nowIso,
    folders: primary.folders?.length ? primary.folders : (secondary.folders || []),
    media: primaryMedia.length ? primaryMedia : secondaryMedia,
    entities: primary.entities?.urls?.length ? primary.entities : (secondary.entities || primary.entities || { urls: [], hashtags: [], mentions: [] }),
    author: {
      ...(secondary.author || {}),
      ...(primary.author || {}),
    },
  };
}

function handleMessage(msg) {
  const nowIso = new Date().toISOString();
  const action = msg?.action || 'ping';

  if (action === 'ping') {
    const queue = loadQueue();
    return {
      ok: true,
      host: 'com.bona.x_analyzer',
      version: '1.0.0',
      queue_count: queue.bookmarks.length,
      queue_path: QUEUE_PATH,
    };
  }

  if (action === 'save_bookmarks') {
    const incomingList = Array.isArray(msg.bookmarks) ? msg.bookmarks : [];
    const queue = loadQueue();
    const byId = new Map(queue.bookmarks.map((b) => [String(b.tweet_id), b]));

    let added = 0;
    let updated = 0;

    for (const rawBm of incomingList) {
      if (!rawBm || !rawBm.tweet_id) continue;
      const id = String(rawBm.tweet_id);
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, {
          ...rawBm,
          tweet_id: id,
          status: rawBm.status || 'available',
          media: cleanMediaList(rawBm.media),
          first_captured_at: nowIso,
          last_captured_at: nowIso,
        });
        added++;
      } else {
        const merged = mergeBookmark(existing, rawBm, nowIso);
        if (richnessScore(rawBm) > richnessScore(existing)) {
          updated++;
        }
        byId.set(id, merged);
      }
    }

    queue.updated_at = nowIso;
    queue.bookmarks = [...byId.values()];
    saveQueue(queue);
    appendLog(`save_bookmarks: incoming=${incomingList.length} added=${added} updated=${updated} total=${queue.bookmarks.length}`);

    return {
      ok: true,
      added,
      updated,
      total: queue.bookmarks.length,
      queue_path: QUEUE_PATH,
    };
  }

  return { ok: false, error: `Unknown action: ${action}` };
}

function writeNativeMessage(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  process.stdout.write(Buffer.concat([header, payload]));
}

let buffer = Buffer.alloc(0);

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const msgLen = buffer.readUInt32LE(0);
    if (msgLen === 0 || msgLen > 10 * 1024 * 1024) {
      appendLog(`Invalid message length: ${msgLen}`);
      process.exit(1);
    }
    if (buffer.length < 4 + msgLen) break;
    const msgBuf = buffer.subarray(4, 4 + msgLen);
    buffer = buffer.subarray(4 + msgLen);
    try {
      const msg = JSON.parse(msgBuf.toString('utf8'));
      const res = handleMessage(msg);
      writeNativeMessage(res);
    } catch (err) {
      appendLog(`Parse/handle error: ${err.message}`);
      writeNativeMessage({ ok: false, error: err.message });
    }
  }
});

process.stdin.on('end', () => {
  process.exit(0);
});
