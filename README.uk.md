# kravt_ / X-Analyzer

[English](README.md) · [Русский](README.ru.md) · **Українська**

**Повністю безкоштовний локальний пайплайн для закладок X (Twitter) та їхнього розбору через AI / Obsidian.**  
Без платного X API. Без хмарних акаунтів. **0% фонового навантаження й 0 МБ RAM у простої.**

![Теми kravt_ X-Analyzer: Ч/Б, Градієнт, Світла](docs/themes-uk.png)

---

## Що вміє X-Analyzer

- **Миттєве збереження в 1 клік:** натискаєш звичайний прапорець Закладки в X — пост одразу зберігається локально з повним текстом (`note_tweet`), розгорнутими посиланнями, GitHub-репозиторіями, точною датою, фото та прямими MP4-посиланнями на відео.
- **Жодних фейкових запитів до X:** пасивно читає власні GraphQL-відповіді X (`page-hook.js`), без `cookies` і `webRequest`.
- **0% навантаження в фоні:** працює через Chrome Native Messaging (`node native-host/host.mjs`) — процес запускається на ~0,3 сек у момент запису в `queue/bookmarks_live.json` і одразу виходить.
- **Готово для Obsidian і AI (`ingest.mjs`):** відсіює вже розібрані ID (`state.json`), розгортає `t.co`, підтягує `stars`, `license` і `README` з GitHub API та збирає `inbox_latest.md` + `inbox_latest.json`.
- **Завантаження відео й аудіо (`download_media.mjs`):** качає MP4 (напряму або через `yt-dlp`) і робить моно MP3 (`ffmpeg`) для швидкого розбору.
- **3 теми й 3 мови:** **Ч/Б** (основна), **Градієнт** (`12L`) і **Світла** + перемикач **UK / EN / RU**.

---

## Швидкий старт

1. Встанови локальний приймач (Windows / macOS / Linux, потрібен Node.js 20+):
   ```bash
   git clone https://github.com/kravt-v/x-analyzer.git
   cd x-analyzer
   node install.mjs
   ```
2. У Chrome відкрий `chrome://extensions/` → увімкни **Режим розробника** → **Завантажити розпаковане** → вибери папку `extension/`.
3. Натисни на іконку розширення (зелений індикатор **«Приймач активний»**) і один раз онови вкладку X (`F5`).
4. Збирай пачку для розбору командою `node ingest.mjs`, за потреби завантажуй відео через `node download_media.mjs <tweet_id>`, а після розбору позначай ID: `node ingest.mjs --mark-done <id1>,<id2>`.

## Тести й ліцензія

```bash
node --test tests/*.test.mjs
```

[MIT](LICENSE) © 2026 Bohdan Kravtsov (`kravt_`)
