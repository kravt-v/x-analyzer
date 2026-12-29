#!/usr/bin/env node
/**
 * Download video, audio (compact MP3 for fast AI listening), or photos for a
 * bookmarked X post (by tweet_id from inbox_latest.json or direct X/YouTube URL).
 *
 * Uses direct MP4 URL from xarchive when available, falls back to yt-dlp,
 * and extracts mono 64k MP3 via ffmpeg for speech/talk analysis.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INBOX_JSON = path.join(__dirname, 'inbox_latest.json');
const MEDIA_DIR = path.join(__dirname, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

async function downloadFile(url, destPath) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return destPath;
}

function runCmd(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: 'pipe' });
  if (r.status !== 0) {
    throw new Error(`${cmd} failed (${r.status}): ${(r.stderr || r.stdout || '').trim()}`);
  }
  return r.stdout;
}

function extractMp3(videoPath, mp3Path) {
  runCmd('ffmpeg', [
    '-y',
    '-i', videoPath,
    '-vn',
    '-ac', '1',
    '-b:a', '64k',
    mp3Path,
  ]);
  return mp3Path;
}

async function main() {
  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith('--'));
  const photosToo = args.includes('--photos');

  if (!target) {
    console.error('Usage: node download_media.mjs <tweet_id_or_url> [--photos]');
    process.exit(1);
  }

  let item = null;
  if (fs.existsSync(INBOX_JSON) && !/^https?:\/\//i.test(target)) {
    const inbox = JSON.parse(fs.readFileSync(INBOX_JSON, 'utf8').replace(/^\uFEFF/, ''));
    item = (inbox.items || []).find((it) => String(it.tweet_id) === String(target)) || null;
  }

  const baseId = item
    ? item.tweet_id
    : (target.match(/status\/(\d+)/)?.[1] || target.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48));

  const outputs = { id: baseId, videos: [], audios: [], photos: [] };

  // 1. Video download
  const mp4Path = path.join(MEDIA_DIR, `${baseId}.mp4`);
  const mp3Path = path.join(MEDIA_DIR, `${baseId}.mp3`);
  const directMp4 = item?.videos?.find((v) => v.mp4_url)?.mp4_url || null;
  const fallbackUrl = item?.youtube_urls?.[0] || item?.tweet_url || (/^https?:\/\//i.test(target) ? target : null);

  let videoDownloaded = false;
  if (directMp4) {
    try {
      await downloadFile(directMp4, mp4Path);
      videoDownloaded = true;
    } catch (err) {
      console.warn(`Direct MP4 failed, trying yt-dlp: ${err.message}`);
    }
  }

  if (!videoDownloaded && fallbackUrl && (!item || item.videos.length > 0 || item.youtube_urls.length > 0)) {
    runCmd('yt-dlp', [
      '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b',
      '--merge-output-format', 'mp4',
      '-o', mp4Path,
      fallbackUrl,
    ]);
    videoDownloaded = fs.existsSync(mp4Path);
  }

  if (videoDownloaded && fs.existsSync(mp4Path)) {
    outputs.videos.push(mp4Path);
    try {
      extractMp3(mp4Path, mp3Path);
      outputs.audios.push(mp3Path);
    } catch (err) {
      console.warn(`Audio extraction skipped: ${err.message}`);
    }
  }

  // 2. Photos download (if requested or post has no video)
  if (item?.photos?.length && (photosToo || !videoDownloaded)) {
    for (let i = 0; i < item.photos.length; i++) {
      const photoPath = path.join(MEDIA_DIR, `${baseId}_img_${i + 1}.jpg`);
      try {
        await downloadFile(item.photos[i].url, photoPath);
        outputs.photos.push(photoPath);
      } catch (err) {
        console.warn(`Photo ${i + 1} failed: ${err.message}`);
      }
    }
  }

  console.log(JSON.stringify(outputs, null, 2));
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
