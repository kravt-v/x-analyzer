// Shared UI helpers & localization (UK / EN / RU) for popup and bookmark confirmation toast.
(() => {
  const DICT = {
    uk: {
      active: 'Приймач активний',
      offline: 'Приймач не відповідає',
      checking: 'Перевірка…',
      savedNone: 'Поки що без закладок',
      savedOne: n => `Зараз збережено ${n} закладку`,
      savedFew: n => `Зараз збережено ${n} закладки`,
      savedMany: n => `Зараз збережено ${n} закладок`,
      sync: 'Синхронізувати',
      syncing: 'Синхронізація…',
      bookmarks: 'Закладки ↗',
      lastCopyLabel: 'Останнє копіювання:',
      neverCopied: 'ще не було',
      justNow: 'щойно',
      minAgo: n => `${n} хв тому`,
      hourAgo: n => `${n} год тому`,
      dayAgo: n => `${n} дн тому`,
      syncedNote: (f, a) => a > 0 ? `Додано +${a} (перевірено ${f})` : `Актуально (${f})`,
      themeRow: 'Тема',
      themeBW: 'Ч/Б',
      themeGradient: 'Градієнт',
      themeLight: 'Світла',
      langRow: 'Мова',
      pending: n => `У черзі на диск: ${n}`,
      noResp: 'X не відповів',
      refreshTab: 'Онови вкладку',
    },
    en: {
      active: 'Receiver active',
      offline: 'Receiver offline',
      checking: 'Checking…',
      savedNone: 'No bookmarks saved yet',
      savedOne: n => `${n} bookmark saved`,
      savedFew: n => `${n} bookmarks saved`,
      savedMany: n => `${n} bookmarks saved`,
      sync: 'Sync now',
      syncing: 'Syncing…',
      bookmarks: 'Bookmarks ↗',
      lastCopyLabel: 'Last copy:',
      neverCopied: 'none yet',
      justNow: 'just now',
      minAgo: n => `${n}m ago`,
      hourAgo: n => `${n}h ago`,
      dayAgo: n => `${n}d ago`,
      syncedNote: (f, a) => a > 0 ? `Added +${a} (${f} checked)` : `Up to date (${f})`,
      themeRow: 'Theme',
      themeBW: 'B&W',
      themeGradient: 'Gradient',
      themeLight: 'Light',
      langRow: 'Language',
      pending: n => `Queued for disk: ${n}`,
      noResp: 'No response from X',
      refreshTab: 'Refresh tab',
    },
    ru: {
      active: 'Приёмник активен',
      offline: 'Приёмник не отвечает',
      checking: 'Проверка…',
      savedNone: 'Пока нет закладок',
      savedOne: n => `Сейчас сохранена ${n} закладка`,
      savedFew: n => `Сейчас сохранено ${n} закладки`,
      savedMany: n => `Сейчас сохранено ${n} закладок`,
      sync: 'Синхронизировать',
      syncing: 'Синхронизация…',
      bookmarks: 'Закладки ↗',
      lastCopyLabel: 'Последнее копирование:',
      neverCopied: 'ещё не было',
      justNow: 'только что',
      minAgo: n => `${n} мин назад`,
      hourAgo: n => `${n} ч назад`,
      dayAgo: n => `${n} дн назад`,
      syncedNote: (f, a) => a > 0 ? `Добавлено +${a} (проверено ${f})` : `Актуально (${f})`,
      themeRow: 'Тема',
      themeBW: 'Ч/Б',
      themeGradient: 'Градиент',
      themeLight: 'Светлая',
      langRow: 'Язык',
      pending: n => `В очереди на диск: ${n}`,
      noResp: 'X не ответил',
      refreshTab: 'Обнови вкладку',
    },
  };

  function detectLang() {
    const raw = (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en').toLowerCase();
    if (raw.startsWith('uk')) return 'uk';
    if (raw.startsWith('ru')) return 'ru';
    return 'en';
  }

  function normalizeTheme(theme) {
    if (theme === '12L' || theme === 'gradient') return 'gradient';
    if (theme === 'light') return 'light';
    return 'bw';
  }

  function getStrings(lang) {
    return DICT[lang] || DICT.en;
  }

  function formatSavedCount(n, lang) {
    const t = getStrings(lang);
    const num = Number(n);
    if (!Number.isFinite(num) || num < 0) return '—';
    if (num === 0) return t.savedNone;
    const m10 = num % 10;
    const m100 = num % 100;
    if (m10 === 1 && m100 !== 11) return t.savedOne(num);
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return t.savedFew(num);
    return t.savedMany(num);
  }

  function formatRelativeTime(iso, lang) {
    const t = getStrings(lang);
    if (!iso) return `${t.lastCopyLabel} ${t.neverCopied}`;
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return `${t.lastCopyLabel} ${t.neverCopied}`;
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    let rel;
    if (diffSec < 60) rel = t.justNow;
    else if (diffSec < 3600) rel = t.minAgo(Math.floor(diffSec / 60));
    else if (diffSec < 86400) rel = t.hourAgo(Math.floor(diffSec / 3600));
    else rel = t.dayAgo(Math.floor(diffSec / 86400));
    return `${t.lastCopyLabel} ${rel}`;
  }

  function mascotIconPath(theme) {
    const norm = normalizeTheme(theme);
    if (norm === 'gradient') return 'icons/mascot-12L.svg';
    if (norm === 'light') return 'icons/mascot-05A-black.svg';
    return 'icons/mascot-05A-white.svg';
  }

  globalThis.KravtUI = {
    detectLang,
    normalizeTheme,
    getStrings,
    formatSavedCount,
    formatRelativeTime,
    mascotIconPath,
  };
})();
