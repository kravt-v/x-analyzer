#!/usr/bin/env node
/**
 * X-Analyzer ingest helper (100% free, zero external npm dependencies).
 *
 * Reads live bookmarks from ./queue/bookmarks_live.json and optional JSON exports
 * (from --file, ./exports, or ~/Downloads), filters out already-processed tweet_ids
 * in state.json, enriches GitHub repos via public GitHub API + raw README, and
 * outputs inbox_latest.json + inbox_latest.md ready for AI analysis or Obsidian import.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXPORTS_DIR = path.join(__dirname, 'exports');
const LIVE_QUEUE_PATH = process.env.X_ANALYZER_QUEUE_PATH
  ? path.resolve(process.env.X_ANALYZER_QUEUE_PATH)
  : path.join(__dirname, 'queue', 'bookmarks_live.json');
const WORK_OUT_DIR = process.env.X_ANALYZER_WORK_DIR
  ? path.resolve(process.env.X_ANALYZER_WORK_DIR)
  : __dirname;
const STATE_PATH = path.join(WORK_OUT_DIR, 'state.json');
const INBOX_JSON = path.join(WORK_OUT_DIR, 'inbox_latest.json');
const INBOX_MD = path.join(WORK_OUT_DIR, 'inbox_latest.md');

fs.mkdirSync(EXPORTS_DIR, { recursive: true });
fs.mkdirSync(WORK_OUT_DIR, { recursive: true });

function parseArgs(argv) {
  const opts = {
    file: null,
    limit: 20,
    all: false,
    noGithub: false,
    markDone: [],
    includeProcessed: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') opts.all = true;
    else if (arg === '--no-github') opts.noGithub = true;
    else if (arg === '--include-processed') opts.includeProcessed = true;
    else if (arg === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (arg.startsWith('--file=')) opts.file = arg.slice('--file='.length);
    else if (arg === '--limit' && argv[i + 1]) opts.limit = Number(argv[++i]) || 20;
    else if (arg.startsWith('--limit=')) opts.limit = Number(arg.slice('--limit='.length)) || 20;
    else if (arg === '--mark-done' && argv[i + 1]) {
      opts.markDone.push(...argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (arg.startsWith('--mark-done=')) {
      opts.markDone.push(...arg.slice('--mark-done='.length).split(',').map((s) => s.trim()).filter(Boolean));
    }
  }
  return opts;
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { processed_ids: {}, last_import: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8').replace(/^\uFEFF/, ''));
    return {
      processed_ids: parsed.processed_ids && typeof parsed.processed_ids === 'object' ? parsed.processed_ids : {},
      last_import: parsed.last_import || null,
    };
  } catch {
    return { processed_ids: {}, last_import: null };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

function findLatestExport(explicitFile) {
  if (explicitFile) {
    const resolved = path.resolve(explicitFile);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Export file not found: ${resolved}`);
    }
    return { path: resolved, fromDownloads: false };
  }

  const searchDirs = [
    ...(process.env.X_ANALYZER_DOWNLOADS_DIR ? [[process.env.X_ANALYZER_DOWNLOADS_DIR, true]] : []),
    [path.join(os.homedir(), 'Downloads'), true],
    [EXPORTS_DIR, false],
  ];
  const candidates = [];

  for (const [dir, fromDownloads] of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!/^xarchive.*\.json$/i.test(name)) continue;
      const fullPath = path.join(dir, name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          candidates.push({ path: fullPath, mtimeMs: stat.mtimeMs, fromDownloads, name });
        }
      } catch {
        // Ignore unreadable entries
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0];
}

function compareBookmarksNewestFirst(a, b) {
  const sa = typeof a.sort_index === 'string' && /^\d+$/.test(a.sort_index) ? BigInt(a.sort_index) : null;
  const sb = typeof b.sort_index === 'string' && /^\d+$/.test(b.sort_index) ? BigInt(b.sort_index) : null;
  if (sa !== null && sb !== null && sa !== sb) {
    return sb > sa ? 1 : -1;
  }
  const ta = a.created_at ? Date.parse(a.created_at) : 0;
  const tb = b.created_at ? Date.parse(b.created_at) : 0;
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return tb - ta;
  }
  const ida = /^\d+$/.test(String(a.tweet_id || '')) ? BigInt(a.tweet_id) : 0n;
  const idb = /^\d+$/.test(String(b.tweet_id || '')) ? BigInt(b.tweet_id) : 0n;
  return idb > ida ? 1 : idb < ida ? -1 : 0;
}

function extractUrls(bm) {
  const set = new Set();
  for (const u of bm.entities?.urls || []) {
    if (u.expanded_url) set.add(u.expanded_url);
    else if (u.url) set.add(u.url);
  }
  if (bm.card?.url) set.add(bm.card.url);

  const rawText = [bm.full_text || '', bm.quoted_tweet?.full_text || ''].join('\n');
  const matches = rawText.match(/https?:\/\/[^\s<>)"'`]+/g) || [];
  for (const m of matches) {
    const cleaned = m.replace(/[.,;:!?)]+$/, '');
    set.add(cleaned);
  }
  return [...set];
}

async function resolveTcoUrls(urls) {
  const out = new Set();
  for (const raw of urls) {
    if (!/^https?:\/\/t\.co\//i.test(raw)) {
      out.add(raw);
      continue;
    }
    try {
      const res = await fetch(raw, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8_000) });
      const loc = res.headers.get('location');
      if (loc && /^https?:\/\//i.test(loc)) {
        out.add(loc);
        continue;
      }
    } catch {
      // Fall back to original URL
    }
    out.add(raw);
  }
  return [...out];
}

const IGNORED_GH_OWNERS = new Set([
  'topics', 'explore', 'settings', 'sponsors', 'marketplace', 'features',
  'pricing', 'login', 'signup', 'join', 'about', 'collections', 'events',
  'trending', 'notifications', 'issues', 'pulls', 'search', 'orgs',
]);

function extractGithubRepos(urls) {
  const repos = new Map();
  for (const raw of urls) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (!/^(www\.)?github\.com$/i.test(u.hostname)) continue;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length < 2) continue;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (IGNORED_GH_OWNERS.has(owner.toLowerCase())) continue;
    if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) continue;
    const key = `${owner}/${repo}`.toLowerCase();
    if (!repos.has(key)) {
      repos.set(key, { owner, repo, full_name: `${owner}/${repo}`, url: `https://github.com/${owner}/${repo}` });
    }
  }
  return [...repos.values()];
}

function extractYoutubeUrls(urls) {
  return urls.filter((raw) => {
    try {
      const h = new URL(raw).hostname.toLowerCase();
      return h === 'youtu.be' || h.endsWith('youtube.com');
    } catch {
      return false;
    }
  });
}

async function fetchGithubInfo(owner, repo) {
  const headers = {
    'User-Agent': 'BoNa-X-Analyzer/1.0',
    'Accept': 'application/vnd.github+json',
  };
  if (process.env.GITHUB_TOKEN) {
    headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const result = {
    full_name: `${owner}/${repo}`,
    url: `https://github.com/${owner}/${repo}`,
    ok: false,
    description: null,
    stars: null,
    language: null,
    license: null,
    topics: [],
    default_branch: 'main',
    pushed_at: null,
    top_level: [],
    skill_signals: [],
    readme_preview: null,
    error: null,
  };

  try {
    const metaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!metaRes.ok) {
      result.error = `GitHub API HTTP ${metaRes.status}`;
      return result;
    }
    const meta = await metaRes.json();
    result.ok = true;
    result.full_name = meta.full_name || result.full_name;
    result.description = meta.description || null;
    result.stars = meta.stargazers_count ?? null;
    result.language = meta.language || null;
    result.license = meta.license?.spdx_id || meta.license?.name || 'NOASSERTION';
    result.topics = Array.isArray(meta.topics) ? meta.topics : [];
    result.default_branch = meta.default_branch || 'main';
    result.pushed_at = meta.pushed_at || null;

    // Fetch top-level directory listing to spot skills/agents/scripts
    const contentsRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (contentsRes.ok) {
      const items = await contentsRes.json();
      if (Array.isArray(items)) {
        result.top_level = items.slice(0, 40).map((it) => `${it.name}${it.type === 'dir' ? '/' : ''}`);
        const signalRe = /(skill|skills|\.claude|\.codex|\.agents|agents\.md|claude\.md|mcp|plugin)/i;
        result.skill_signals = result.top_level.filter((n) => signalRe.test(n));
      }
    }

    // Fetch raw README without consuming GitHub REST API quota
    for (const candidate of ['README.md', 'readme.md', 'Readme.md']) {
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(result.default_branch)}/${candidate}`;
      const r = await fetch(rawUrl, { signal: AbortSignal.timeout(12_000) });
      if (r.ok) {
        const text = await r.text();
        result.readme_preview = text.slice(0, 3500);
        break;
      }
    }
  } catch (err) {
    result.error = err.message;
  }

  return result;
}

function guessCategoryHint(bm, githubRepos, youtubeUrls) {
  const text = `${bm.full_text || ''} ${bm.quoted_tweet?.full_text || ''}`.toLowerCase();
  const hasVideo = (bm.media || []).some((m) => m.type === 'video') || youtubeUrls.length > 0;
  const hasPhoto = (bm.media || []).some((m) => m.type === 'photo');

  if (githubRepos.length > 0 || /\b(github|repo|skill\.md|skills|mcp|agent|claude code|codex|open.?source)\b/.test(text)) {
    return 'github-skills';
  }
  if (hasVideo && /\b(edit|editing|motion|after effects|premiere|transition|hook|b-roll|cut|montage|монтаж|анімац)\b/.test(text)) {
    return 'editing';
  }
  if (hasVideo) {
    return 'video-study';
  }
  if (hasPhoto && /\b(ui|ux|design|typography|brand|logo|layout|figma|poster|banner|дизайн|типограф)\b/.test(text)) {
    return 'design';
  }
  return 'post-idea';
}

function buildTweetUrl(bm) {
  const handle = bm.author?.screen_name || 'i';
  return `https://x.com/${handle}/status/${bm.tweet_id}`;
}

function formatDuration(ms) {
  if (!ms || typeof ms !== 'number') return null;
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function renderMarkdownDigest(payload) {
  const lines = [
    `# X-Analyzer Inbox (${payload.generated_at})`,
    '',
    `- Джерело: \`${payload.source_file}\``,
    `- Усього в архіві: **${payload.stats.total_in_export}**`,
    `- Нових (нерозібраних): **${payload.stats.total_new}**`,
    `- Підготовлено в цьому батчі: **${payload.items.length}**`,
    '',
    '---',
    '',
  ];

  for (const [idx, item] of payload.items.entries()) {
    lines.push(`## ${idx + 1}. @${item.author.screen_name || 'unknown'} — \`${item.tweet_id}\``);
    lines.push(`- **Посилання:** ${item.tweet_url}`);
    lines.push(`- **Дата посту:** ${item.created_at || 'невідомо'}`);
    lines.push(`- **Підказка категорії:** \`${item.category_hint}\``);
    if (item.folders.length) lines.push(`- **Папки X:** ${item.folders.join(', ')}`);
    lines.push('');
    lines.push('**Текст:**');
    lines.push(item.full_text ? item.full_text.split('\n').map((l) => `> ${l}`).join('\n') : '> *(порожній текст)*');
    lines.push('');

    if (item.quoted_tweet?.full_text) {
      lines.push(`**Цитований твіт (@${item.quoted_tweet.author?.screen_name || '?'}):**`);
      lines.push(item.quoted_tweet.full_text.split('\n').map((l) => `> ${l}`).join('\n'));
      lines.push('');
    }

    if (item.videos.length) {
      lines.push('**Відео в пості:**');
      for (const v of item.videos) {
        lines.push(`- Тривалість: ${v.duration_label || '?'} | MP4: ${v.mp4_url || 'немає'}`);
      }
      lines.push(`- Команда скачування: \`node download_media.mjs ${item.tweet_id}\``);
      lines.push('');
    }

    if (item.youtube_urls.length) {
      lines.push(`**YouTube:** ${item.youtube_urls.join(', ')}`);
      lines.push('');
    }

    if (item.photos.length) {
      lines.push(`**Зображення (${item.photos.length}):** ${item.photos.map((p) => p.url).join(' , ')}`);
      lines.push('');
    }

    if (item.github_repos.length) {
      lines.push('**GitHub-репозиторії:**');
      for (const g of item.github_repos) {
        lines.push(`- [${g.full_name}](${g.url}) | ⭐ ${g.stars ?? '?'} | Мова: ${g.language || '?'} | Ліцензія: ${g.license || '?'}`);
        if (g.description) lines.push(`  - Опис: ${g.description}`);
        if (g.skill_signals?.length) lines.push(`  - Сигнали скілів/агентів: \`${g.skill_signals.join(', ')}\``);
        if (g.top_level?.length) lines.push(`  - Корінь репо: \`${g.top_level.slice(0, 15).join(', ')}\``);
        if (g.error) lines.push(`  - Помилка GitHub API: ${g.error}`);
      }
      lines.push('');
    }

    if (item.external_urls.length) {
      lines.push(`**Усі зовнішні лінки:** ${item.external_urls.join(' | ')}`);
      lines.push('');
    }

    lines.push('---');
    lines.push('');
  }

  return lines.join('\n');
}

function richnessScore(bm) {
  let s = 0;
  if (bm.captured_via === 'graphql' || !bm.captured_via) s += 50;
  if (bm.entities?.urls?.length) s += 15;
  if (bm.media?.some((m) => m.variants?.length)) s += 20;
  if (bm.media?.length) s += 5;
  if (bm.full_text) s += Math.min(10, Math.floor(bm.full_text.length / 80));
  return s;
}

function loadCombinedBookmarks(opts) {
  const byId = new Map();
  const sources = [];
  let account = { user_id: null, screen_name: null, exported_at: null };

  const mergeList = (list) => {
    for (const bm of list) {
      if (!bm || !bm.tweet_id || bm.status === 'unavailable') continue;
      const id = String(bm.tweet_id);
      const prev = byId.get(id);
      if (!prev || richnessScore(bm) >= richnessScore(prev)) {
        byId.set(id, { ...prev, ...bm, tweet_id: id });
      }
    }
  };

  if (opts.file) {
    const found = findLatestExport(opts.file);
    const raw = JSON.parse(fs.readFileSync(found.path, 'utf8').replace(/^\uFEFF/, ''));
    sources.push(found.path);
    account = {
      user_id: raw.export_metadata?.user_id || null,
      screen_name: raw.export_metadata?.screen_name || null,
      exported_at: raw.export_metadata?.exported_at || null,
    };
    mergeList(Array.isArray(raw.bookmarks) ? raw.bookmarks : []);
    return { bookmarks: [...byId.values()], sources, account };
  }

  // 1. Live zero-click autopilot queue (primary)
  if (fs.existsSync(LIVE_QUEUE_PATH)) {
    const raw = JSON.parse(fs.readFileSync(LIVE_QUEUE_PATH, 'utf8').replace(/^\uFEFF/, ''));
    sources.push(LIVE_QUEUE_PATH);
    account.exported_at = raw.updated_at || account.exported_at;
    mergeList(Array.isArray(raw.bookmarks) ? raw.bookmarks : []);
  }

  // 2. Fallback / latest xarchive snapshot if present
  const found = findLatestExport(null);
  if (found) {
    let archivePath = found.path;
    if (found.fromDownloads) {
      const dest = path.join(EXPORTS_DIR, path.basename(found.path));
      fs.copyFileSync(found.path, dest);
      archivePath = dest;
    }
    const raw = JSON.parse(fs.readFileSync(archivePath, 'utf8').replace(/^\uFEFF/, ''));
    sources.push(archivePath);
    account = {
      user_id: raw.export_metadata?.user_id || account.user_id,
      screen_name: raw.export_metadata?.screen_name || account.screen_name,
      exported_at: account.exported_at || raw.export_metadata?.exported_at || null,
    };
    mergeList(Array.isArray(raw.bookmarks) ? raw.bookmarks : []);
  }

  return { bookmarks: [...byId.values()], sources, account };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const state = loadState();

  if (opts.markDone.length > 0) {
    const now = new Date().toISOString();
    for (const id of opts.markDone) {
      state.processed_ids[id] = { processed_at: now };
    }
    saveState(state);
    console.log(`Marked ${opts.markDone.length} bookmark(s) as processed in ${STATE_PATH}`);
    return;
  }

  const { bookmarks: available, sources, account } = loadCombinedBookmarks(opts);
  if (sources.length === 0) {
    console.error('Не знайдено жодного джерела закладок (queue/bookmarks_live.json або xarchive*.json).');
    console.error('Натисни Закладку в X (з підключеним розширенням extension/) або передай --file <шлях>.');
    process.exit(1);
  }
  const archivePath = sources.join(' + ');
  const bookmarks = available;
  available.sort(compareBookmarksNewestFirst);

  const unseen = opts.includeProcessed
    ? available
    : available.filter((b) => !state.processed_ids[String(b.tweet_id)]);

  const selected = opts.all ? unseen : unseen.slice(0, opts.limit);
  const ghCache = new Map();
  let ghFetches = 0;

  const items = [];
  for (const bm of selected) {
    const rawUrls = extractUrls(bm);
    const urls = opts.noGithub ? rawUrls : await resolveTcoUrls(rawUrls);
    const ghRefs = extractGithubRepos(urls);
    const youtubeUrls = extractYoutubeUrls(urls);
    const enrichedRepos = [];

    for (const ref of ghRefs) {
      const key = ref.full_name.toLowerCase();
      if (opts.noGithub) {
        enrichedRepos.push(ref);
      } else if (ghCache.has(key)) {
        enrichedRepos.push(ghCache.get(key));
      } else if (ghFetches < 25) {
        ghFetches++;
        const info = await fetchGithubInfo(ref.owner, ref.repo);
        ghCache.set(key, info);
        enrichedRepos.push(info);
      } else {
        enrichedRepos.push({ ...ref, error: 'Skipped (per-run GitHub rate limit cap 25)' });
      }
    }

    const videos = (bm.media || [])
      .filter((m) => m.type === 'video' || m.type === 'animated_gif')
      .map((m) => ({
        type: m.type,
        duration_ms: m.duration_ms || null,
        duration_label: formatDuration(m.duration_ms),
        thumbnail_url: m.thumbnail_url || m.url || null,
        mp4_url: m.variants?.[0]?.url || null,
      }));

    const photos = (bm.media || [])
      .filter((m) => m.type === 'photo')
      .map((m) => ({ url: m.url, alt_text: m.alt_text || null }));

    items.push({
      tweet_id: String(bm.tweet_id),
      tweet_url: buildTweetUrl(bm),
      created_at: bm.created_at || null,
      sort_index: bm.sort_index || null,
      folders: Array.isArray(bm.folders) ? bm.folders : [],
      author: {
        name: bm.author?.name || null,
        screen_name: bm.author?.screen_name || null,
        followers_count: bm.author?.followers_count ?? null,
      },
      metrics: bm.metrics || null,
      full_text: bm.full_text || '',
      quoted_tweet: bm.quoted_tweet || null,
      card: bm.card || null,
      external_urls: urls,
      youtube_urls: youtubeUrls,
      github_repos: enrichedRepos,
      videos,
      photos,
      category_hint: guessCategoryHint(bm, enrichedRepos, youtubeUrls),
    });
  }

  const payload = {
    generated_at: new Date().toISOString(),
    source_file: archivePath,
    account,
    stats: {
      total_in_export: bookmarks.length,
      available_in_export: available.length,
      total_new: unseen.length,
      batch_count: items.length,
    },
    items,
  };

  fs.writeFileSync(INBOX_JSON, JSON.stringify(payload, null, 2), 'utf8');
  fs.writeFileSync(INBOX_MD, renderMarkdownDigest(payload), 'utf8');

  state.last_import = {
    at: payload.generated_at,
    source_file: archivePath,
    total_in_export: bookmarks.length,
    total_new: unseen.length,
  };
  saveState(state);

  console.log(`Source: ${archivePath}`);
  console.log(`Bookmarks in export: ${bookmarks.length} | New: ${unseen.length} | Batch prepared: ${items.length}`);
  console.log(`Output JSON: ${INBOX_JSON}`);
  console.log(`Output MD:   ${INBOX_MD}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
