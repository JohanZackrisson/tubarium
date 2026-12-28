import type { HistoryItem } from './parse.ts';
import type { FeedItem, Likes, StoredVideo, SubsFeed, Subscriptions, WatchEvent } from './messages.ts';
import type { ChannelItem } from './parse.ts';
import { agoToTime, isoDate } from './dates.ts';

// Layout in browser.storage.local:
//   videos: Record<videoId, StoredVideo>
//   order:  string[]  most recently watched first, as YouTube lists them

export async function loadAll(): Promise<{ videos: Record<string, StoredVideo>; order: string[] }> {
  const got = await browser.storage.local.get(['videos', 'order']);
  return { videos: (got.videos as Record<string, StoredVideo>) ?? {}, order: (got.order as string[]) ?? [] };
}

/**
 * Merges one page of history into storage. Items found in this sync go to the
 * top in page order; everything else keeps its old relative position.
 * Returns how many videos were new.
 */
export async function mergeBatch(
  items: (HistoryItem & { watchedDate?: string })[],
  syncOrder: string[],
): Promise<number> {
  const { videos, order } = await loadAll();
  const now = Date.now();
  let added = 0;
  for (const item of items) {
    const prev = videos[item.videoId];
    if (!prev) {
      added++;
    }
    // The last day wins: the page can list a clip under an older day too, or have a day header we can't read.
    const recordedDay = prev?.watchedAt ? isoDate(new Date(prev.watchedAt)) : undefined;
    const watchedDate = latestDay(recordedDay, prev?.watchedDate, item.watchedDate);
    videos[item.videoId] = {
      ...prev,
      ...stripUndefined(item),
      progressPercent: furthest(prev?.progressPercent, item.progressPercent),
      watchedDate,
      firstSyncedAt: prev?.firstSyncedAt ?? now,
      lastSeenAt: now,
    };
  }
  const seen = new Set(syncOrder);
  const newOrder = placeNebulaPlays([...syncOrder, ...order.filter((id) => !seen.has(id))], videos);
  await browser.storage.local.set({ videos, order: newOrder });
  return added;
}

/** The latest of some YYYY-MM-DD days. */
function latestDay(...days: (string | undefined)[]): string | undefined {
  return days.filter((d) => d !== undefined).sort().at(-1);
}

/** The furthest you've got in a clip, so opening a finished one again doesn't make it unfinished. */
function furthest(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined || b === undefined ? (a ?? b) : Math.max(a, b);
}

/** Whether your last play was on Nebula: a later day means you've played it on YouTube since. */
export function lastPlayedOnNebula(v: StoredVideo | undefined): boolean {
  return v?.watchedOn === 'nebula' && !!v.watchedAt && isoDate(new Date(v.watchedAt)) === v.watchedDate;
}

/** YouTube's history doesn't list plays on Nebula, so put those back where their time belongs. */
export function placeNebulaPlays(order: string[], videos: Record<string, StoredVideo>): string[] {
  const isNebula = (id: string) => lastPlayedOnNebula(videos[id]);
  const plays = order.filter(isNebula).sort((a, b) => videos[a].watchedAt! - videos[b].watchedAt!);
  if (!plays.length) {
    return order;
  }
  const out = order.filter((id) => !isNebula(id));
  for (const id of plays) {
    const { watchedAt, watchedDate } = videos[id];
    // Before the first video last watched earlier. On the same day that takes a recorded time.
    const i = out.findIndex((o) => {
      const v = videos[o];
      if (!v?.watchedDate) {
        return false;
      }
      return (
        v.watchedDate < watchedDate! || (v.watchedDate === watchedDate && !!v.watchedAt && v.watchedAt < watchedAt!)
      );
    });
    out.splice(i < 0 ? out.length : i, 0, id);
  }
  return out;
}

const MAX_WATCH_TIMES = 50;

/** Records that a video was started now, and moves it to the top of the history. */
export async function recordWatch(e: WatchEvent): Promise<void> {
  const { videos, order } = await loadAll();
  const prev = videos[e.videoId];
  const now = Date.now();
  const base: StoredVideo = prev ?? {
    videoId: e.videoId,
    title: '',
    isShort: e.isShort,
    firstSyncedAt: now,
    lastSeenAt: now,
  };
  videos[e.videoId] = {
    ...base,
    ...(prev?.title
      ? {}
      : stripUndefined({ title: e.title, channelName: e.channelName, channelId: e.channelId, duration: e.duration })),
    videoId: e.videoId,
    isShort: prev?.isShort ?? e.isShort,
    watchedOn: e.via,
    watchedAt: e.at,
    watchedDate: isoDate(new Date(e.at)),
    watchTimes: [e.at, ...(prev?.watchTimes ?? [])].slice(0, MAX_WATCH_TIMES),
  };
  await browser.storage.local.set({ videos, order: [e.videoId, ...order.filter((id) => id !== e.videoId)] });
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export async function saveSubscriptions(channels: ChannelItem[]): Promise<void> {
  // An empty list most likely means the page didn't load properly, so keep what we had.
  if (!channels.length) {
    return;
  }
  await browser.storage.local.set({ subscriptions: { fetchedAt: Date.now(), channels } satisfies Subscriptions });
}

/** Replaces everything stored with `data`. Returns what was there before. */
export async function replaceAll(data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const before = await browser.storage.local.get(null);
  // Write first: if that fails, for example because the disk is full, nothing is lost.
  await browser.storage.local.set(data);
  await browser.storage.local.remove(Object.keys(before).filter((k) => !Object.hasOwn(data, k)));
  return before;
}

const MAX_FEED_ITEMS = 1000;

/** Adds the latest feed to the stored one, keeping when each upload was first seen. */
export async function saveFeed(items: HistoryItem[]): Promise<void> {
  const prev = ((await browser.storage.local.get('subsFeed')).subsFeed as SubsFeed | undefined)?.items ?? [];
  const firstSeen = new Map(prev.map((i) => [i.videoId, i.firstSeenAt]));
  const now = Date.now();
  const prevPublished = new Map(prev.map((i) => [i.videoId, i.publishedAt]));
  const fresh: FeedItem[] = items.map((i) => ({
    ...i,
    firstSeenAt: firstSeen.get(i.videoId) ?? now,
    publishedAt: prevPublished.get(i.videoId) ?? agoToTime(i.publishedText, now),
  }));
  const ids = new Set(fresh.map((i) => i.videoId));
  const merged = [...fresh, ...prev.filter((i) => !ids.has(i.videoId))].slice(0, MAX_FEED_ITEMS);
  await browser.storage.local.set({ subsFeed: { fetchedAt: now, items: merged } satisfies SubsFeed });
}

/**
 * Saves your Liked videos. A complete read replaces the list, so unliked videos drop out;
 * a partial one (a quick sync that stopped early) only adds to it.
 */
export async function saveLikes(items: HistoryItem[], complete: boolean): Promise<void> {
  const prev = (await browser.storage.local.get('likes')).likes as Likes | undefined;
  const now = Date.now();
  const videos: Likes['videos'] = complete ? {} : { ...(prev?.videos ?? {}) };
  for (const it of items) {
    videos[it.videoId] = { ...it, likedSeenAt: prev?.videos[it.videoId]?.likedSeenAt ?? now };
  }
  const ids = items.map((i) => i.videoId);
  const seen = new Set(ids);
  const order = complete ? ids : [...ids, ...(prev?.order ?? []).filter((id) => !seen.has(id) && videos[id])];
  await browser.storage.local.set({ likes: { fetchedAt: now, videos, order } satisfies Likes });
}

/** Remembers when you last opened a channel page, so its uploads count as seen. */
export async function markChannelVisited(channelId: string): Promise<void> {
  const got = ((await browser.storage.local.get('channelSeenAt')).channelSeenAt as Record<string, number>) ?? {};
  got[channelId] = Date.now();
  await browser.storage.local.set({ channelSeenAt: got });
}

/** Saves how far you've got in a video you're watching in this Firefox, if that's further than before. */
export async function recordProgress(videoId: string, percent: number): Promise<void> {
  const { videos } = await loadAll();
  const v = videos[videoId];
  if (!v || (v.progressPercent !== undefined && v.progressPercent >= percent)) {
    return;
  }
  v.progressPercent = percent;
  v.progressAt = Date.now();
  await browser.storage.local.set({ videos });
}
