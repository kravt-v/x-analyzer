/** Accept only actual bookmark timelines. An unrecognized response is not an empty list. */
const list = value => Array.isArray(value) ? value.filter(Boolean) : [];
const idOk = id => typeof id === 'string' && /^\d{1,22}$/.test(id);
const TWITTER_EPOCH_MS = 1288834974657n;

function snowflakeToIso(id) {
  if (!idOk(id)) return null;
  try {
    const ms = Number((BigInt(id) >> 22n) + TWITTER_EPOCH_MS);
    if (!Number.isFinite(ms) || ms < 1288834974657 || ms > 4102444800000) return null;
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function firstNumber(...values) {
  for (const v of values) {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

export function parseTweet(raw, sortIndex = null) {
  const result = raw?.__typename === 'TweetWithVisibilityResults' ? raw.tweet : raw;
  if ((!result?.legacy && !result?.details) || !idOk(result.rest_id || result.legacy?.id_str)) return null;
  return normalizeTweet(result, sortIndex);
}

export function parsePage(payload) {
  const data = payload?.data;
  const key = Object.keys(data || {}).find(k => /^bookmarks?_(?:timeline|timeline_v\d+)$/.test(k));
  const root = data?.[key];
  const instructions = root?.timeline?.instructions ?? root?.instructions;
  if (!Array.isArray(instructions)) throw Error('X не передав стрічку закладок');
  const unique = new Map();
  let more = false, unavailable = 0, unknown = 0, known = instructions.length === 0;
  function item(content, sortIndex) {
    const raw = content?.tweet_results?.result;
    if (content?.tweet_results && (!raw || ['TweetTombstone', 'TweetUnavailable'].includes(raw.__typename))) {
      unavailable++;
      return;
    }
    const bm = parseTweet(raw, sortIndex);
    if (bm) unique.set(bm.tweet_id, bm);
    else unknown++;
  }
  for (const instruction of instructions) {
    const entries = instruction?.entry ? [instruction.entry] : instruction?.entries;
    if ((instruction?.type || instruction?.__typename) === 'TimelineTerminateTimeline') known = true;
    if (!Array.isArray(entries)) continue;
    known = true;
    for (const entry of entries) {
      const c = entry?.content;
      const cursor = c?.cursorType || c?.cursor_type;
      const entryId = entry?.entryId ?? entry?.entry_id;
      const sortIndex = entry?.sortIndex ?? entry?.sort_index;
      if (cursor || entryId?.startsWith('cursor-')) {
        if (/^bottom$/i.test(cursor) || entryId?.startsWith('cursor-bottom-')) more = !!c?.value;
      } else if (Array.isArray(c?.items)) {
        for (const sub of c.items) item(sub?.item?.itemContent ?? sub?.item?.item_content, sortIndex);
      } else if (!c?.itemContent?.promotedMetadata) item(c?.itemContent ?? c?.item_content, sortIndex);
    }
  }
  if (!known || (unknown && !unique.size)) throw Error('X змінив формат елементів закладок');
  return { tweets: [...unique.values()], more, unavailable, unknown };
}

export function parseBookmarksResponse(payload) {
  return parsePage(payload).tweets;
}

function normalizeTweet(result, sortIndex) {
  const legacy = result.legacy || {};
  const core = result.core?.user_results?.result;
  const userLegacy = core?.legacy || {};
  const noteResult = result.note_tweet?.note_tweet_results?.result;
  const fullText = noteResult?.text || result.details?.full_text || legacy.full_text || '';
  const tweetId = String(result.rest_id || legacy.id_str || '');
  const detailsMs = Number(result.details?.created_at_ms ?? result.created_at_ms);
  const created = Number.isFinite(detailsMs) && detailsMs > 0 ? new Date(detailsMs) : null;
  const counts = result.counts || {};

  return {
    tweet_id: tweetId,
    sort_index: sortIndex,
    status: 'available',
    captured_via: 'graphql',
    created_at:
      legacy.created_at ||
      result.details?.created_at ||
      (created && Number.isFinite(created.getTime()) ? created.toISOString() : null) ||
      snowflakeToIso(tweetId),
    full_text: fullText,
    lang: result.details?.lang || legacy.lang || null,
    folders: [],
    author: {
      user_id: core?.rest_id || userLegacy?.id_str || null,
      screen_name: core?.core?.screen_name || userLegacy?.screen_name || null,
      name: core?.core?.name || userLegacy?.name || null,
      followers_count: firstNumber(userLegacy?.followers_count, core?.followers_count),
    },
    metrics: {
      likes: firstNumber(counts.favorite_count, counts.like_count, counts.likes, legacy.favorite_count),
      retweets: firstNumber(counts.retweet_count, counts.repost_count, counts.retweets, legacy.retweet_count),
      replies: firstNumber(counts.reply_count, counts.replies, legacy.reply_count),
      bookmarks: firstNumber(counts.bookmark_count, counts.bookmarks, legacy.bookmark_count),
      views: firstNumber(result.views?.count, counts.view_count, counts.views),
    },
    entities: extractEntities(result),
    media: extractMedia(result),
    quoted_tweet: extractQuotedTweet(result),
    card: extractCard(result),
  };
}

function extractEntities(result) {
  const entities = result.legacy?.entities || {};
  const note = result.note_tweet?.note_tweet_results?.result?.entity_set;
  const urls = new Map();
  for (const u of [...list(entities.urls), ...list(result.url_entities), ...list(result.details?.url_entities), ...list(note?.urls)]) {
    const key = u.expanded_url || u.url;
    if (/^https?:\/\//i.test(key)) urls.set(key, u);
  }
  return {
    urls: [...urls.values()].map((u) => ({
      url: u.url,
      expanded_url: u.expanded_url,
      display_url: u.display_url,
    })),
    hashtags: list(note?.hashtags ?? result.details?.hashtag_entities ?? entities.hashtags).map((h) => h.text),
    mentions: list(note?.user_mentions ?? result.mention_entities ?? entities.user_mentions).map((m) => ({
      screen_name: m.screen_name,
      user_id: m.id_str,
    })),
  };
}

function collectMediaSignals(node) {
  const mp4Variants = new Map();
  const imageUrls = [];
  let durationMs = null;
  let altText = null;
  let rawType = null;

  const stack = [node];
  let budget = 200;
  while (stack.length && budget-- > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (Array.isArray(cur)) {
      for (const el of cur) stack.push(el);
      continue;
    }

    if (!altText && typeof (cur.ext_alt_text || cur.alt_text) === 'string') {
      altText = cur.ext_alt_text || cur.alt_text;
    }
    if (durationMs == null && typeof (cur.duration_millis ?? cur.duration_ms) === 'number') {
      durationMs = cur.duration_millis ?? cur.duration_ms;
    }
    if (!rawType && typeof cur.__typename === 'string') {
      if (/video/i.test(cur.__typename)) rawType = 'video';
      else if (/gif/i.test(cur.__typename)) rawType = 'animated_gif';
      else if (/image|photo/i.test(cur.__typename)) rawType = 'photo';
    }
    if (!rawType && typeof cur.type === 'string' && /^(photo|video|animated_gif)$/i.test(cur.type)) {
      rawType = cur.type.toLowerCase();
    }

    if (typeof cur.url === 'string' && /^https:\/\//.test(cur.url)) {
      const ct = String(cur.content_type || cur.contentType || '');
      if (ct === 'video/mp4' || /\.mp4(?:$|\?)/i.test(cur.url)) {
        mp4Variants.set(cur.url, {
          bitrate: Number(cur.bitrate ?? cur.bit_rate) || 0,
          content_type: 'video/mp4',
          url: cur.url,
        });
      }
    }

    for (const key of ['original_img_url', 'media_url_https', 'preview_image_url', 'thumbnail_url']) {
      if (typeof cur[key] === 'string' && /^https:\/\//.test(cur[key])) {
        imageUrls.push(cur[key]);
      }
    }

    for (const val of Object.values(cur)) {
      if (val && typeof val === 'object') stack.push(val);
    }
  }

  return {
    rawType,
    altText,
    durationMs,
    imageUrl: imageUrls[0] || null,
    variants: [...mp4Variants.values()].sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0)),
  };
}

function normalizeMediaItem(m) {
  if (!m || typeof m !== 'object') return null;
  const info = m.media_info || m.media_results?.result?.media_info || m;
  const sig = collectMediaSignals(m);
  const directImg =
    m.media_url_https ||
    info.original_img_url ||
    info.preview_image?.original_img_url ||
    info.media_url_https ||
    sig.imageUrl;

  const hasVideo =
    sig.variants.length > 0 ||
    Boolean(m.video_info || info.video_info) ||
    sig.rawType === 'video' ||
    sig.rawType === 'animated_gif';

  if (!directImg && !hasVideo) return null;

  const type = hasVideo ? (sig.rawType === 'animated_gif' ? 'animated_gif' : 'video') : 'photo';
  const photoUrl =
    directImg && type === 'photo'
      ? (directImg.includes('?') ? directImg : `${directImg}?format=jpg&name=orig`)
      : directImg;

  const item = {
    type,
    url: photoUrl || null,
    alt_text: m.ext_alt_text || info.ext_alt_text || sig.altText || null,
  };

  if (type === 'video' || type === 'animated_gif') {
    item.thumbnail_url = directImg || null;
    item.duration_ms = m.video_info?.duration_millis ?? info.video_info?.duration_millis ?? sig.durationMs ?? null;
    item.variants = sig.variants;
  }

  return item;
}

function extractMedia(result) {
  const legacy = result.legacy || {};
  const primary = list(result.media_entities2);
  const legacyMedia = list(legacy.extended_entities?.media ?? legacy.entities?.media);
  const rawList = primary.length ? primary : legacyMedia;

  const normalized = rawList.map(normalizeMediaItem).filter(Boolean);
  if (normalized.length > 0) return normalized;
  if (primary.length && legacyMedia.length) {
    return legacyMedia.map(normalizeMediaItem).filter(Boolean);
  }
  return [];
}

function extractQuotedTweet(result) {
  let q = result.quoted_status_result?.result || result.quoted_tweet_results?.result;
  if (!q) return null;
  if (q.__typename === 'TweetWithVisibilityResults') q = q.tweet;
  if (!q || ['TweetTombstone', 'TweetUnavailable'].includes(q.__typename)) return null;

  const legacy = q.legacy || {};
  const core = q.core?.user_results?.result;
  const userLegacy = core?.legacy || {};
  return {
    tweet_id: q.rest_id || legacy.id_str || null,
    media: extractMedia(q),
    entities: extractEntities(q),
    full_text: q.note_tweet?.note_tweet_results?.result?.text || q.details?.full_text || legacy.full_text || null,
    author: {
      screen_name: core?.core?.screen_name || userLegacy?.screen_name || null,
      name: core?.core?.name || userLegacy?.name || null,
    },
  };
}

function extractCard(result) {
  const card = result.card?.legacy;
  if (!card) return null;
  const bindings = Object.create(null);
  for (const pair of list(card.binding_values)) {
    bindings[pair.key] = pair.value?.string_value || pair.value?.scribe_value?.description || null;
  }
  return {
    type: card.name || null,
    url: bindings.card_url || bindings.url || null,
    title: bindings.title || null,
    description: bindings.description || null,
  };
}
