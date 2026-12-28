// Two experimental ways to find videos worth watching. Pure functions, so they
// can be unit-tested in Node; app.ts gathers the inputs from storage.
import type { HistoryItem } from './parse.ts';
import type { StoredVideo } from './messages.ts';

const DAY = 86_400_000;

/** "1.3M views", "1,234 views", "12K", "1,3 mn visningar", "12 tn visningar" → a number. */
export function parseViews(text: string | undefined): number | undefined {
  if (!text) {
    return undefined;
  }
  const t = text.toLowerCase().replace(/\u00a0/g, ' ');
  if (/no views|inga visningar/.test(t)) {
    return 0;
  }
  const m = t.match(/(\d[\d.,\s]*)\s*(k|m|b|tn|mn|md|mdr)?\b/);
  if (!m) {
    return undefined;
  }
  const raw = m[1].trim().replace(/\s/g, '');
  const unit = m[2];
  let n: number;
  if (unit) {
    // With a unit the separator is a decimal point: "1.3M", "1,3 mn".
    n = Number(raw.replace(',', '.'));
  } else {
    // Without one, separators group thousands: "1,234,567" or "1.234.567".
    n = Number(raw.replace(/[.,]/g, ''));
  }
  if (!Number.isFinite(n)) {
    return undefined;
  }
  const mult =
    unit === 'k' || unit === 'tn'
      ? 1e3
      : unit === 'm' || unit === 'mn'
        ? 1e6
        : unit === 'b' || unit === 'md' || unit === 'mdr'
          ? 1e9
          : 1;
  return Math.round(n * mult);
}

function median(xs: number[]): number | undefined {
  if (!xs.length) {
    return undefined;
  }
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** How much you like a channel, from what you've told us and what you've watched. */
export interface ChannelTaste {
  /** Your 1–5 stars, if you rated it. */
  rating?: number;
  /** Of the channel's videos in your history with progress info, the share you watched to 90%+. */
  finishRate?: number;
  /** How many of its videos are in your history. */
  watched: number;
  /** How many of its videos you liked on YouTube. */
  liked?: number;
}

export function channelTastes(
  videos: Record<string, StoredVideo>,
  ratings: Record<string, number>,
  channelOf: (v: StoredVideo) => string | undefined,
  liked: HistoryItem[] = [],
): Map<string, ChannelTaste> {
  const acc = new Map<string, { watched: number; withProgress: number; finished: number }>();
  for (const v of Object.values(videos)) {
    const key = channelOf(v);
    if (!key) {
      continue;
    }
    const a = acc.get(key) ?? { watched: 0, withProgress: 0, finished: 0 };
    a.watched++;
    if (v.progressPercent !== undefined) {
      a.withProgress++;
      if (v.progressPercent >= 90) {
        a.finished++;
      }
    }
    acc.set(key, a);
  }
  const out = new Map<string, ChannelTaste>();
  for (const [key, a] of acc) {
    out.set(key, {
      rating: ratings[key],
      watched: a.watched,
      finishRate: a.withProgress >= 3 ? a.finished / a.withProgress : undefined,
    });
  }
  for (const [key, rating] of Object.entries(ratings)) {
    if (!out.has(key)) {
      out.set(key, { rating, watched: 0 });
    }
  }
  for (const v of liked) {
    const key = channelOf(v as StoredVideo);
    if (!key) {
      continue;
    }
    const t = out.get(key) ?? { rating: ratings[key], watched: 0 };
    t.liked = (t.liked ?? 0) + 1;
    out.set(key, t);
  }
  return out;
}

/** -1 … +2: stars count most; likes and finishing a channel's videos count some; watching many counts a little. */
export function tasteBoost(t: ChannelTaste | undefined): number {
  if (!t) {
    return 0;
  }
  let b = 0;
  if (t.rating) {
    b += (t.rating - 3) * 0.4; // -0.8 … +0.8
  }
  if (t.finishRate !== undefined) {
    b += (t.finishRate - 0.5) * 0.8; // -0.4 … +0.4
  }
  b += Math.min(0.3, Math.log10(1 + t.watched) * 0.15);
  if (t.liked) {
    b += Math.min(0.5, 0.2 + t.liked * 0.1);
  }
  return b;
}

export interface Upload extends HistoryItem {
  publishedAt?: number;
}

export interface MissedHit {
  video: Upload;
  channelKey: string;
  views: number;
  /** The channel's typical (median) views for an upload this old. */
  typical: number;
  /** views / typical */
  ratio: number;
  score: number;
}

/**
 * Unwatched uploads that did much better than their channel usually does.
 * A new upload hasn't had time to collect views, so its yardstick is scaled
 * down by age (full after two weeks).
 */
export function missedHits(
  channels: { key: string; uploads: Upload[] }[],
  isSeen: (u: Upload) => boolean,
  tastes: Map<string, ChannelTaste>,
  now: number,
  opts: { minRatio?: number; includeShorts?: boolean } = {},
): MissedHit[] {
  const minRatio = opts.minRatio ?? 1.5;
  const out: MissedHit[] = [];
  for (const { key, uploads } of channels) {
    const pool = uploads.filter((u) => opts.includeShorts || !u.isShort);
    const settled = pool
      .filter((u) => !u.publishedAt || now - u.publishedAt >= 14 * DAY)
      .map((u) => parseViews(u.viewCountText))
      .filter((n): n is number => n !== undefined && n > 0);
    const base = median(settled);
    if (!base || settled.length < 5) {
      continue;
    }
    const taste = tastes.get(key);
    for (const u of pool) {
      if (isSeen(u)) {
        continue;
      }
      const views = parseViews(u.viewCountText);
      if (!views) {
        continue;
      }
      const ageDays = u.publishedAt ? Math.max(0.5, (now - u.publishedAt) / DAY) : 14;
      const typical = base * Math.min(1, Math.sqrt(ageDays / 14));
      const ratio = views / typical;
      if (ratio < minRatio) {
        continue;
      }
      out.push({ video: u, channelKey: key, views, typical, ratio, score: Math.log2(ratio) + tasteBoost(taste) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

// ---------- related to what you finished ----------

/** What YouTube suggested next to one video you finished. */
export interface RelatedSet {
  seed: { videoId: string; title: string; channelKey?: string; liked?: boolean };
  items: HistoryItem[];
}

export interface RelatedPick {
  video: HistoryItem;
  /** Titles of the finished videos that led here, best first. */
  because: string[];
  /** Weighted count of finished videos that suggested it. */
  votes: number;
  newChannel: boolean;
  score: number;
}

/**
 * Picks the videos that say most about your taste: ones you liked count most,
 * then ones you finished; recent ones first, favouring channels you rated highly,
 * at most two per channel. `likedOrder` is your Liked videos, newest first.
 */
export function pickSeeds(
  videos: Record<string, StoredVideo>,
  order: string[],
  tastes: Map<string, ChannelTaste>,
  channelOf: (v: StoredVideo) => string | undefined,
  limit = 15,
  liked: HistoryItem[] = [],
): StoredVideo[] {
  const likedIds = new Set(liked.map((v) => v.videoId));
  const finished = order
    .map((id) => videos[id])
    .filter((v): v is StoredVideo => !!v && !v.isShort && ((v.progressPercent ?? 0) >= 90 || likedIds.has(v.videoId)))
    .slice(0, 200);
  const inFinished = new Set(finished.map((v) => v.videoId));
  // Likes that aren't in your history (watched elsewhere, or long ago) still count, as the oldest.
  const extra = liked
    .filter((v) => !v.isShort && !inFinished.has(v.videoId) && (!videos[v.videoId] || !!videos[v.videoId].title))
    .slice(0, 100)
    .map((v) => ({ ...v, firstSyncedAt: 0, lastSeenAt: 0 }));
  const pool = [...finished, ...extra];
  const scored = pool.map((v, i) => {
    const t = tastes.get(channelOf(v) ?? '');
    const recency = i < finished.length ? 1 - i / Math.max(1, finished.length) : 0; // 1 for the newest
    const disliked = t?.rating !== undefined && t.rating <= 2;
    return { v, score: disliked ? -Infinity : recency + tasteBoost(t) + (likedIds.has(v.videoId) ? 1 : 0) };
  });
  scored.sort((a, b) => b.score - a.score);
  const perChannel = new Map<string, number>();
  const out: StoredVideo[] = [];
  for (const { v, score } of scored) {
    if (score === -Infinity) {
      continue;
    }
    const key = channelOf(v) ?? v.videoId;
    const n = perChannel.get(key) ?? 0;
    if (n >= 2) {
      continue;
    }
    perChannel.set(key, n + 1);
    out.push(v);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

/**
 * Ranks videos suggested next to several of your finished videos highest.
 * Each seed votes with weight 1 + its channel's taste; the video's own channel
 * taste and view count add a little.
 */
export function rankRelated(
  sets: RelatedSet[],
  isSeen: (v: HistoryItem) => boolean,
  tastes: Map<string, ChannelTaste>,
  knownChannels: Set<string>,
  opts: { includeShorts?: boolean } = {},
): RelatedPick[] {
  const picks = new Map<string, RelatedPick & { seedWeights: { title: string; w: number }[] }>();
  for (const set of sets) {
    // A seed you liked counts half again as much.
    const w = Math.max(0.3, 1 + tasteBoost(tastes.get(set.seed.channelKey ?? ''))) * (set.seed.liked ? 1.5 : 1);
    const seenHere = new Set<string>();
    for (const it of set.items) {
      if (seenHere.has(it.videoId) || it.videoId === set.seed.videoId) {
        continue;
      }
      seenHere.add(it.videoId);
      if (!opts.includeShorts && it.isShort) {
        continue;
      }
      if (isSeen(it)) {
        continue;
      }
      const p = picks.get(it.videoId) ?? {
        video: it,
        because: [],
        votes: 0,
        newChannel: !!it.channelId && !knownChannels.has(it.channelId),
        score: 0,
        seedWeights: [],
      };
      p.votes += w;
      p.seedWeights.push({ title: set.seed.title, w });
      picks.set(it.videoId, p);
    }
  }
  const out: RelatedPick[] = [];
  for (const p of picks.values()) {
    const t = p.video.channelId ? tastes.get(p.video.channelId) : undefined;
    if (t?.rating !== undefined && t.rating <= 2) {
      continue;
    }
    const views = parseViews(p.video.viewCountText) ?? 0;
    p.score = p.votes + tasteBoost(t) * 0.5 + Math.log10(1 + views) * 0.05;
    p.because = p.seedWeights.sort((a, b) => b.w - a.w).map((s) => s.title);
    const { seedWeights: _, ...pick } = p;
    out.push(pick);
  }
  return out.sort((a, b) => b.score - a.score);
}
