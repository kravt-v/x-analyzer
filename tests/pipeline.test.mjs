import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseBookmarksResponse, parsePage, parseTweet } from '../extension/parser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('v2.1 extension manifest uses minimal permissions, 12L icons, compact popup, and deterministic ID', () => {
  const extManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
  const hostManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'native-host', 'com.bona.x_analyzer.json'), 'utf8')
  );

  assert.ok(extManifest.key, 'manifest.json must contain deterministic key');
  const der = Buffer.from(extManifest.key, 'base64');
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  const derivedId = [...hex].map((c) => String.fromCharCode('a'.charCodeAt(0) + parseInt(c, 16))).join('');

  assert.deepEqual(hostManifest.allowed_origins, [`chrome-extension://${derivedId}/`]);
  assert.ok(fs.existsSync(hostManifest.path), `host path must exist: ${hostManifest.path}`);
  assert.equal(extManifest.action?.default_popup, 'popup.html', 'Must use compact popup on toolbar');
  assert.equal(extManifest.side_panel, undefined, 'Must not force full-height Side Panel');
  assert.deepEqual([...extManifest.permissions].sort(), ['nativeMessaging', 'storage']);

  for (const sz of ['16', '32', '48', '128']) {
    assert.equal(extManifest.icons?.[sz], `icons/icon${sz}.png`);
    assert.equal(extManifest.action?.default_icon?.[sz], `icons/icon${sz}.png`);
    assert.ok(fs.existsSync(path.join(ROOT, 'extension', 'icons', `icon${sz}.png`)), `missing icon${sz}.png`);
  }

  for (const rel of [
    'background.js', 'content.js', 'page-hook.js', 'parser.js', 'popup.html', 'popup.js', 'ui-shared.js',
    'icons/mascot-12L.svg', 'icons/mascot-05A-white.svg', 'icons/mascot-05A-black.svg',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, 'extension', rel)), `missing extension/${rel}`);
  }
});

test('parser handles classic legacy GraphQL bookmarks (long text, expanded URLs, highest-bitrate MP4)', () => {
  const sample = {
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [
            {
              type: 'TimelineAddEntries',
              entries: [
                {
                  entryId: 'tweet-2137667561420636197',
                  sortIndex: '9999999',
                  content: {
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '2137667561420636197',
                          core: {
                            user_results: {
                              result: {
                                rest_id: '42',
                                core: { screen_name: 'creator_x', name: 'Creator X' },
                                legacy: { followers_count: 1200 },
                              },
                            },
                          },
                          note_tweet: {
                            note_tweet_results: {
                              result: {
                                text: 'Long post with GitHub repo',
                                entity_set: {
                                  urls: [
                                    {
                                      url: 'https://t.co/x',
                                      expanded_url: 'https://github.com/Leonxlnx/taste-skill',
                                      display_url: 'github.com/Leonxlnx/taste-skill',
                                    },
                                  ],
                                },
                              },
                            },
                          },
                          legacy: {
                            full_text: 'Truncated...',
                            extended_entities: {
                              media: [
                                {
                                  type: 'video',
                                  media_url_https: 'https://pbs.twimg.com/thumb.jpg',
                                  video_info: {
                                    duration_millis: 15000,
                                    variants: [
                                      { bitrate: 256000, content_type: 'video/mp4', url: 'https://video.twimg.com/low.mp4' },
                                      { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/high.mp4' },
                                    ],
                                  },
                                },
                              ],
                            },
                          },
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

  const parsed = parseBookmarksResponse(sample);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].tweet_id, '2137667561420636197');
  assert.equal(parsed[0].captured_via, 'graphql');
  assert.equal(parsed[0].full_text, 'Long post with GitHub repo');
  assert.equal(parsed[0].entities.urls[0].expanded_url, 'https://github.com/Leonxlnx/taste-skill');
  assert.equal(parsed[0].media[0].type, 'video');
  assert.equal(parsed[0].media[0].variants[0].url, 'https://video.twimg.com/high.mp4');
  assert.match(parsed[0].created_at, /^2026-12-28T21:50:37\.\d{3}Z$/);
});

test('parser extracts modern X details/counts/media_entities2 video and photo formats', () => {
  const modernVideoTweet = {
    rest_id: '2137700136667042128',
    core: {
      user_results: {
        result: {
          rest_id: '1666103476945031168',
          core: { screen_name: 'rryssf', name: 'Robert Youssef' },
        },
      },
    },
    details: {
      full_text: 'Sam Altman lecture',
      lang: 'en',
    },
    counts: {
      like_count: 236,
      repost_count: 52,
      reply_count: 14,
      bookmark_count: 808,
    },
    views: { count: '132099' },
    media_entities2: [
      {
        ext_alt_text: 'Stanford talk',
        media_info: {
          __typename: 'ApiVideo',
          duration_millis: 2414718,
          preview_image: {
            original_img_url: 'https://pbs.twimg.com/amplify_video_thumb/demo.jpg',
          },
          variants: [
            { bit_rate: 256000, content_type: 'video/mp4', url: 'https://video.twimg.com/270p.mp4' },
            { bit_rate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/720p.mp4' },
          ],
        },
      },
      {
        media_info: {
          __typename: 'ApiImage',
          original_img_url: 'https://pbs.twimg.com/media/photo1.jpg',
        },
      },
    ],
  };

  const bm = parseTweet(modernVideoTweet);
  assert.ok(bm);
  assert.equal(bm.tweet_id, '2137700136667042128');
  assert.match(bm.created_at, /^2026-12-29T00:00:03\.\d{3}Z$/);
  assert.equal(bm.metrics.likes, 236);
  assert.equal(bm.metrics.retweets, 52);
  assert.equal(bm.metrics.bookmarks, 808);
  assert.equal(bm.metrics.views, 132099);
  assert.equal(bm.media.length, 2);
  assert.equal(bm.media[0].type, 'video');
  assert.equal(bm.media[0].duration_ms, 2414718);
  assert.equal(bm.media[0].thumbnail_url, 'https://pbs.twimg.com/amplify_video_thumb/demo.jpg');
  assert.equal(bm.media[0].variants[0].url, 'https://video.twimg.com/720p.mp4');
  assert.equal(bm.media[1].type, 'photo');
  assert.equal(bm.media[1].url, 'https://pbs.twimg.com/media/photo1.jpg?format=jpg&name=orig');

  assert.throws(() => parsePage({ data: { unrelated: {} } }), /стрічку закладок/);
});

test('ingest.mjs runs cleanly against an isolated export fixture with zero errors', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xan-pipe-'));
  try {
    const fixture = path.join(ROOT, 'tests', 'fixtures', 'sample_export.json');
    const res = spawnSync(process.execPath, [path.join(ROOT, 'ingest.mjs'), '--file', fixture, '--no-github'], {
      encoding: 'utf8',
      env: { ...process.env, X_ANALYZER_WORK_DIR: tmpDir, X_ANALYZER_QUEUE_PATH: path.join(tmpDir, 'empty_queue.json') },
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.match(res.stdout, /Bookmarks in export: 3 \| New: 3 \| Batch prepared: 3/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
