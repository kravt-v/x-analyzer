import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HOST_CMD = path.join(ROOT, 'native-host', 'host.cmd');

function sendNative(msg, queuePath) {
  return new Promise((resolve, reject) => {
    const child = spawn('cmd.exe', ['/d', '/c', HOST_CMD], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, X_ANALYZER_QUEUE_PATH: queuePath },
    });
    const payload = Buffer.from(JSON.stringify(msg), 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);

    let stdout = Buffer.alloc(0);
    let stderr = '';
    child.stdout.on('data', (d) => { stdout = Buffer.concat([stdout, d]); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        return reject(new Error(`Host exited ${code}. stderr=${stderr} raw=${stdout.toString('utf8')}`));
      }
      if (stdout.length < 4) {
        return reject(new Error(`Short stdout (${stdout.length} bytes). stderr=${stderr}`));
      }
      const len = stdout.readUInt32LE(0);
      assert.equal(stdout.length - 4, len, `Expected exact frame length ${len}, got ${stdout.length - 4}`);
      const body = JSON.parse(stdout.subarray(4, 4 + len).toString('utf8'));
      resolve(body);
    });

    child.stdin.write(Buffer.concat([header, payload]));
    child.stdin.end();
  });
}

test('native host responds to ping with clean 4-byte LE framing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xan-ping-'));
  const qPath = path.join(tmpDir, 'bookmarks_live.json');
  try {
    const res = await sendNative({ action: 'ping' }, qPath);
    assert.equal(res.ok, true);
    assert.equal(res.host, 'com.bona.x_analyzer');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('native host merges instant_dom then upgrades with richer graphql payload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xan-merge-'));
  const qPath = path.join(tmpDir, 'bookmarks_live.json');
  try {
    const r1 = await sendNative({
      action: 'save_bookmarks',
      bookmarks: [{
        tweet_id: 'test_9001',
        captured_via: 'instant_dom',
        full_text: 'Short preview',
        author: { screen_name: 'tester' },
      }],
    }, qPath);
    assert.equal(r1.ok, true);
    assert.equal(r1.added, 1);

    const r2 = await sendNative({
      action: 'save_bookmarks',
      bookmarks: [{
        tweet_id: 'test_9001',
        captured_via: 'graphql',
        full_text: 'Full long tweet text with expanded GitHub link',
        author: { screen_name: 'tester', name: 'Tester Full' },
        entities: { urls: [{ expanded_url: 'https://github.com/example/repo' }], hashtags: [], mentions: [] },
        media: [{ type: 'video', variants: [{ bitrate: 1000, url: 'https://video.example/v.mp4' }] }],
      }],
    }, qPath);
    assert.equal(r2.ok, true);
    assert.equal(r2.added, 0);
    assert.equal(r2.updated, 1);

    const r3 = await sendNative({
      action: 'save_bookmarks',
      bookmarks: [{
        tweet_id: 'test_9001',
        captured_via: 'instant_dom',
        full_text: 'Short preview',
        author: { screen_name: 'tester' },
      }],
    }, qPath);
    assert.equal(r3.ok, true);
    assert.equal(r3.updated, 0);

    const saved = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    const entry = saved.bookmarks.find((b) => b.tweet_id === 'test_9001');
    assert.equal(entry.captured_via, 'graphql');
    assert.equal(entry.entities.urls[0].expanded_url, 'https://github.com/example/repo');
    assert.equal(entry.media[0].variants[0].url, 'https://video.example/v.mp4');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('native host strips corrupt media stubs like { alt_text: null } and accepts valid media', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xan-clean-'));
  const qPath = path.join(tmpDir, 'bookmarks_live.json');
  try {
    await sendNative({
      action: 'save_bookmarks',
      bookmarks: [{
        tweet_id: 'test_9002',
        captured_via: 'graphql',
        full_text: 'Tweet with old corrupt media stub',
        media: [{ alt_text: null }],
      }],
    }, qPath);

    let saved = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    assert.deepEqual(saved.bookmarks[0].media, []);

    const r2 = await sendNative({
      action: 'save_bookmarks',
      bookmarks: [{
        tweet_id: 'test_9002',
        captured_via: 'graphql',
        full_text: 'Tweet with old corrupt media stub',
        media: [{ type: 'video', url: 'https://pbs.twimg.com/t.jpg', variants: [{ bitrate: 1000, url: 'https://video.twimg.com/v.mp4' }] }],
      }],
    }, qPath);
    assert.equal(r2.updated, 1);

    saved = JSON.parse(fs.readFileSync(qPath, 'utf8'));
    assert.equal(saved.bookmarks[0].media[0].type, 'video');
    assert.equal(saved.bookmarks[0].media[0].variants[0].url, 'https://video.twimg.com/v.mp4');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
