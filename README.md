# kravt_ / X-Analyzer

**English** · [Русский](README.ru.md) · [Українська](README.uk.md)

**100% free, local-first X (Twitter) bookmark capture & AI analysis pipeline.**  
No paid X API keys. No cloud accounts. **0% background CPU / 0 MB idle RAM.**

![kravt_ X-Analyzer themes showcase (B&W, Gradient, Light)](docs/themes-en.png)

---

## Why X-Analyzer?

Bookmarking great GitHub repos, editing breakdowns, design references, and lectures on X is effortless — actually reviewing and using them is painful. Paid tools want \$10–20/month and upload your data to third-party servers, while standard web clippers break on X's dynamic feed and lose video URLs.

**X-Analyzer** solves this cleanly and locally:
- **Instant capture on click:** Click the native Bookmark icon on X → the post is saved locally immediately, including full long-form text (`note_tweet`), expanded links, GitHub URLs, exact UTC timestamp, images, and highest-bitrate direct MP4 video URLs.
- **Zero fake X requests:** Passively observes X's own GraphQL responses inside your logged-in browser (`page-hook.js`), without injecting custom scraping requests or requesting `cookies` / `webRequest` permissions.
- **0% background footprint:** Uses Chrome Native Messaging (`node native-host/host.mjs`). The browser spawns Node for ~0.3s only when a bookmark is saved, writes atomically to `queue/bookmarks_live.json`, and exits immediately.
- **AI & Obsidian ready (`ingest.mjs`):** Deduplicates bookmarks (`state.json`), resolves `t.co` links, fetches public GitHub metadata (`stars`, `license`, `README`), and writes a clean `inbox_latest.md` + `inbox_latest.json` batch ready for Claude, Codex, Gemini, or Obsidian.
- **Media downloader (`download_media.mjs`):** Downloads direct MP4 videos (or falls back to `yt-dlp`) and extracts compact mono 64k MP3 via `ffmpeg` for fast lecture/video summarization.
- **3 Brand Themes & 3 Languages:** Switch between **B&W** (default), **Gradient**, and **Light** + **EN / UK / RU** right inside the compact toolbar popup.

---

## How It Works

```text
Click Bookmark on X (or click "Sync now" in popup)
  │
  ▼
Chrome Extension (MV3 · minimal permissions: storage + nativeMessaging)
  ├── page-hook.js (MAIN world)   → passively caches X's own GraphQL post objects
  ├── content.js (ISOLATED world) → captures click instantly + 2s toast confirmation
  └── background.js               → validates & sends batch via Native Messaging
  │
  ▼
native-host/host.mjs (spawned on-demand ~0.3s, then exits → 0 MB idle RAM)
  └── queue/bookmarks_live.json (atomic local JSON queue)
  │
  ▼
node ingest.mjs
  ├── resolves t.co short links
  ├── enriches GitHub repos (stars, license, README)
  └── outputs inbox_latest.md + inbox_latest.json → ready for Obsidian / AI agent
```

---

## Quick Start (1 Minute)

### Requirements
- **Node.js 20+** (zero external `npm` packages needed — uses only Node built-ins)
- **Chrome, Edge, Brave, or Chromium** (v120+)
- Optional for video/audio downloads: `ffmpeg` and `yt-dlp`

### 1. Clone & register the local receiver
```bash
git clone https://github.com/kravt-v/x-analyzer.git
cd x-analyzer
node install.mjs
```
`install.mjs` automatically detects **Windows, macOS, or Linux**, creates the local Native Messaging wrapper pointing to your folder, and registers it for Chrome / Edge / Brave (no admin/sudo needed).

### 2. Load the extension in Chrome
1. Open `chrome://extensions/`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** and select the `extension/` folder inside this repo
4. Pin **kravt_ · X-Analyzer** to your toolbar and refresh your open X tab once (`F5`)

Click the extension icon — you should see a green dot and **Receiver active**.

### 3. Capture & analyze bookmarks
- **Automatic:** Just click the Bookmark button on any post on `x.com` — it saves straight to `queue/bookmarks_live.json`.
- **Sync from mobile:** Saved bookmarks on your phone? Click **Sync now** in the popup to pull your latest 20 bookmarks in a short-lived background tab.
- **Prepare AI / Obsidian batch:**
  ```bash
  node ingest.mjs
  ```
  This generates `inbox_latest.md` and `inbox_latest.json` with expanded URLs and GitHub repo details.
- **Download video + audio for a post (optional):**
  ```bash
  node download_media.mjs <tweet_id>
  ```
- **Mark processed bookmarks as done:**
  ```bash
  node ingest.mjs --mark-done <tweet_id_1>,<tweet_id_2>
  ```

---

## Privacy & Security

- **100% local:** Your bookmarks never leave your machine (only public GitHub API calls happen when you run `ingest.mjs`, which can be disabled with `--no-github`).
- **Minimal permissions:** Only `storage` and `nativeMessaging` + host access strictly to `x.com` / `twitter.com`. No `cookies`, no `webRequest`, no `tabs` permission.
- **Trusted storage isolation:** `chrome.storage.local` uses `TRUSTED_CONTEXTS` access level so page scripts cannot inspect extension storage.
- **Clean uninstall:** Run `node install.mjs --uninstall` and remove the extension from `chrome://extensions/`.

---

## Tests

```bash
node --test tests/*.test.mjs
```

All 8 unit, parser, Native Messaging framing, and 3-pass E2E simulation tests run in isolated temp directories without touching your live bookmarks.

---

## Roadmap

- [ ] Standalone JSON / Markdown export button directly in popup (zero Native Host option)
- [ ] Optional sources beyond X: GitHub Stars, YouTube Watch Later, Reddit Saved
- [ ] Chrome Web Store package

---

## License

[MIT](LICENSE) © 2026 Bohdan Kravtsov (`kravt_`)
