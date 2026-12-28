// Background side of Nebula: reads Nebula's public channel and episode lists
// (no sign-in) and works out which of your YouTube clips are there too.
import type {
  ChannelUploads,
  Likes,
  StoredRelated,
  StoredVideo,
  SubsFeed,
  Subscriptions,
  WatchEvent,
} from './messages.ts';
import type { HistoryItem } from './parse.ts';
import { channelKey } from './channels.ts';
import { applyPlays, nebulaChannelSlug, nebulaOnlySlug, type NebulaPlay } from './nebulahistory.ts';
import type { NebulaHistoryRead } from './nebularead.ts';
import { clearBusy, setBusy } from './busy.ts';
import { makeQueue, type InTurn } from './queue.ts';
import { loadSettings } from './settings.ts';
import { loadAll } from './storage.ts';
import { agoToTime } from './dates.ts';
import {
  API,
  nebulaReader,
  planCatchUp,
  readChannel,
  readDirectory,
  readNewClips,
  withFirstSeen,
  withNewClips,
} from './nebulafetch.ts';
import {
  channelMatcher,
  EPISODES_VERSION,
  matchClips,
  nebulaOnlyClips,
  type Clip,
  type NebulaChannel,
  type NebulaDirectory,
  type NebulaEpisodes,
  type NebulaFollows,
  type NebulaMatches,
  type NebulaOnly,
  type NebulaOverrides,
  type NebulaPairs,
  type Span,
} from './nebula.ts';

const NEBULA_ORIGINS = { origins: ['https://nebula.tv/*', `${API}/*`] };
const DIRECTORY_MS = 24 * 60 * 60 * 1000;
const EPISODES_MS = 60 * 60 * 1000;

/** Whether Nebula is turned on in Settings, and Firefox lets us read it. */
export async function mayUseNebula(): Promise<boolean> {
  return (await loadSettings()).useNebula && (await browser.permissions.contains(NEBULA_ORIGINS));
}

const log = (...args: unknown[]) => console.log('[Tubarium] Nebula:', ...args);
const get = nebulaReader((ms) =>
  setBusy('nebula', `Nebula asked to slow down; going on in ${Math.round(ms / 1000)} seconds…`),
);

interface KnownChannel {
  name?: string;
  clips: Map<string, Clip & HistoryItem>;
}

/** Every YouTube channel and clip the extension has seen, from all its lists. */
function collect(got: Record<string, unknown>): Map<string, KnownChannel> {
  const videos = Object.values((got.videos as Record<string, StoredVideo> | undefined) ?? {});
  const subs = (got.subscriptions as Subscriptions | undefined)?.channels ?? [];
  const idByName = new Map<string, string>();
  for (const v of videos) {
    if (v.channelId && v.channelName) {
      idByName.set(v.channelName, v.channelId);
    }
  }
  for (const c of subs) {
    idByName.set(c.name, c.channelId);
  }

  const out = new Map<string, KnownChannel>();
  const channel = (key: string, name?: string) => {
    let c = out.get(key);
    if (!c) {
      out.set(key, (c = { clips: new Map() }));
    }
    c.name ??= name;
    return c;
  };
  for (const c of subs) {
    channel(c.channelId, c.name);
  }
  const add = (v: HistoryItem & { publishedAt?: number }, seenAt: number) => {
    if (nebulaOnlySlug(v.videoId)) {
      return;
    }
    const channelId = v.channelId ?? idByName.get(v.channelName ?? '');
    const key = channelKey({ channelId, channelName: v.channelName });
    if (!key) {
      return;
    }
    const c = channel(key, v.channelName);
    const publishedAt = v.publishedAt ?? agoToTime(v.publishedText, seenAt);
    const prev = c.clips.get(v.videoId);
    // Prefer the listing that says when it was posted.
    if (!prev || (!prev.publishedAt && publishedAt)) {
      c.clips.set(v.videoId, { ...v, channelId, duration: v.duration ?? prev?.duration, publishedAt });
    }
  };
  const feed = got.subsFeed as SubsFeed | undefined;
  for (const v of feed?.items ?? []) {
    add(v, feed!.fetchedAt);
  }
  for (const [k, val] of Object.entries(got)) {
    if (!k.startsWith('channel:')) {
      continue;
    }
    const c = val as ChannelUploads;
    for (const v of c.items) {
      add({ ...v, channelId: v.channelId ?? c.channelId, channelName: v.channelName ?? c.channelName }, c.fetchedAt);
    }
  }
  const related = got.discoverRelated as StoredRelated | undefined;
  for (const s of related?.sets ?? []) {
    for (const v of s.items) {
      add(v, related!.fetchedAt);
    }
  }
  const likes = got.likes as Likes | undefined;
  for (const v of Object.values(likes?.videos ?? {})) {
    add(v, likes!.fetchedAt);
  }
  for (const v of videos) {
    add(v, v.lastSeenAt);
  }
  return out;
}

function matchChannels(
  known: Map<string, KnownChannel>,
  dir: NebulaDirectory,
  overrides: NebulaOverrides,
): Map<string, NebulaChannel> {
  const find = channelMatcher(dir.channels);
  const bySlug = new Map(dir.channels.map((c) => [c.slug, c]));
  const out = new Map<string, NebulaChannel>();
  for (const [key, { name }] of known) {
    const own = overrides[key];
    const hit = own === null ? undefined : own ? bySlug.get(own) : name ? find(name) : undefined;
    if (hit) {
      out.set(key, hit);
    }
  }
  return out;
}

/**
 * The Nebula channels whose clips a sync reads: those of your YouTube subscriptions, and the ones you follow on
 * Nebula. Any other channel is read when you open its page: then `opened` is its key, and it's the only one.
 */
function channelsToRead(
  got: Record<string, unknown>,
  dir: NebulaDirectory,
  opened: string | undefined,
): Map<string, NebulaChannel> {
  const matched = matchChannels(collect(got), dir, (got.nebulaOverrides as NebulaOverrides | undefined) ?? {});
  const follows = (got.nebulaFollows as NebulaFollows | undefined)?.channels ?? [];
  let list: (NebulaChannel | undefined)[];
  if (opened) {
    const slug = nebulaChannelSlug(opened);
    list = [slug ? [...follows, ...dir.channels].find((c) => c.slug === slug) : matched.get(opened)];
  } else {
    const subs = (got.subscriptions as Subscriptions | undefined)?.channels ?? [];
    list = [...subs.map((c) => matched.get(c.channelId)), ...follows];
  }
  return new Map(list.filter((c) => c !== undefined).map((c) => [c.slug, c]));
}

/** The same clip can come out on YouTube a little earlier than on Nebula. */
const MARGIN_MS = 3 * 24 * 60 * 60 * 1000;

/** The times for which we've read all of a channel's YouTube uploads. */
function uploadsKnown(key: string, got: Record<string, unknown>): Span[] {
  const out: Span[] = [];
  const oldest = (times: (number | undefined)[]) => Math.min(...times.filter((t) => t !== undefined));
  const cache = got[`channel:${key}`] as ChannelUploads | undefined;
  if (cache) {
    // Without any older uploads left to load, the list is complete.
    const from = cache.continuation
      ? oldest(cache.items.map((i) => agoToTime(i.publishedText, cache.fetchedAt))) + MARGIN_MS
      : 0;
    out.push({ from, to: cache.fetchedAt });
  }
  const feed = got.subsFeed as SubsFeed | undefined;
  if (feed && (got.subscriptions as Subscriptions | undefined)?.channels.some((c) => c.channelId === key)) {
    out.push({ from: oldest(feed.items.map((i) => i.publishedAt)) + MARGIN_MS, to: feed.fetchedAt });
  }
  return out;
}

/** Works out the matches from what's stored, and saves them if they changed. */
async function rematch(): Promise<void> {
  const got = await browser.storage.local.get(null);
  const dir = got.nebula as NebulaDirectory | undefined;
  if (!dir) {
    return;
  }
  const known = collect(got);
  const pairs = (got.nebulaPairs as NebulaPairs | undefined) ?? {};
  const now = Date.now();
  const matches: NebulaMatches = { channels: {}, clips: {} };
  const lists = new Map<string, NebulaEpisodes | undefined>();
  for (const [key, neb] of matchChannels(known, dir, (got.nebulaOverrides as NebulaOverrides | undefined) ?? {})) {
    matches.channels[key] = neb.slug;
    const list = got[`nebulaEpisodes:${neb.slug}`] as NebulaEpisodes | undefined;
    lists.set(key, list);
    for (const [videoId, e] of matchClips([...known.get(key)!.clips.values()], list?.items ?? [], now, pairs)) {
      matches.clips[videoId] = { slug: e.slug, title: e.title };
    }
  }
  const taken = new Set(Object.values(matches.clips).map((c) => c.slug));
  const only: NebulaOnly = {};
  for (const [key, list] of lists) {
    // Older lists don't say what's only on Nebula. They're read again at the next sync.
    if (!key.startsWith('UC') || list?.v !== EPISODES_VERSION) {
      continue;
    }
    const clips = nebulaOnlyClips(list.items, taken, uploadsKnown(key, got), now, pairs);
    if (clips.length) {
      only[key] = clips;
    }
  }
  const changed = Object.entries({ nebulaMatches: matches, nebulaOnly: only }).filter(
    ([k, v]) => JSON.stringify(v) !== JSON.stringify(got[k]),
  );
  if (changed.length) {
    await browser.storage.local.set(Object.fromEntries(changed));
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
const oneSyncAtATime = makeQueue();

/**
 * Matches again shortly, once a burst of storage changes has settled,
 * fetching episodes for channels that are new to it.
 */
export function rematchSoon(): void {
  clearTimeout(timer);
  timer = setTimeout(() => void rematchNow(), 1000);
}

async function rematchNow(): Promise<void> {
  try {
    if (!(await mayUseNebula())) {
      return;
    }
    // What's stored may be enough, and reading Nebula's lists can take a while.
    await rematch();
    await syncNebula(false);
  } catch (e) {
    log(e);
  }
}

/**
 * Refreshes the Nebula lists that are out of date, then matches. One run at a time.
 * With `opened`, the key of a channel page you opened, it only refreshes that channel's list.
 * Resolves to how many channels couldn't be read; the next run tries those again.
 */
export function syncNebula(full: boolean, opened?: string): Promise<number> {
  // A request during a run waits for it, then runs with what has changed since.
  return oneSyncAtATime(() => doSync(full, opened));
}

async function doSync(full: boolean, opened: string | undefined): Promise<number> {
  if (!(await mayUseNebula())) {
    return 0;
  }
  const got = await browser.storage.local.get(null);
  let dir = got.nebula as NebulaDirectory | undefined;
  try {
    if (full || !dir || Date.now() - dir.fetchedAt > DIRECTORY_MS) {
      setBusy('nebula', 'Reading Nebula’s channel list…');
      dir = await readDirectory(get);
      await browser.storage.local.set({ nebula: dir });
      log('channels on Nebula', dir.channels.length);
    }
    return await refreshClips(channelsToRead(got, dir, opened), got, full);
  } finally {
    // Even if Nebula couldn't be reached, match against what's stored.
    try {
      await rematch();
    } finally {
      clearBusy('nebula');
    }
  }
}

/** Brings the clip lists of `channels` up to date. Returns how many couldn't be read. */
async function refreshClips(
  channels: Map<string, NebulaChannel>,
  got: Record<string, unknown>,
  full: boolean,
): Promise<number> {
  const keyOf = (slug: string) => `nebulaEpisodes:${slug}`;
  const stored = (slug: string) => got[keyOf(slug)] as NebulaEpisodes | undefined;
  const usable = (slug: string) => stored(slug)?.v === EPISODES_VERSION;
  const now = Date.now();
  // Channels that are new to us or have an old kind of list, and all of them in a full sync, are read one by one.
  const whole = [...channels.keys()].filter((slug) => full || !usable(slug));
  const old = [...channels.keys()].filter(
    (slug) => !full && usable(slug) && now - stored(slug)!.fetchedAt >= EPISODES_MS,
  );
  const { since, alone } = planCatchUp(Object.fromEntries(old.map((slug) => [slug, stored(slug)!.fetchedAt])), now);

  let failed = 0;
  if (since !== undefined) {
    const together = old.filter((slug) => !alone.includes(slug));
    setBusy('nebula', 'Reading new clips on Nebula…');
    try {
      const fresh = await readNewClips(get, since);
      // As of when it was asked for, so a clip published meanwhile is still new next time.
      await browser.storage.local.set(
        Object.fromEntries(together.map((slug) => {
          const old = stored(slug)!;
          return [keyOf(slug), withFirstSeen(withNewClips(old, fresh.get(slug), now), old)];
        })),
      );
      log('read new clips of', together.length, 'channels in one list');
    } catch (e) {
      failed += together.length;
      log('could not read the list of new clips', e);
    }
  }
  for (const slug of [...alone, ...whole]) {
    if (!(await mayUseNebula())) {
      // You turned it off meanwhile.
      break;
    }
    const channel = channels.get(slug)!;
    setBusy('nebula', `Reading ${channel.title}’s clips on Nebula…`);
    try {
      const old = stored(slug);
      const next = await readChannel(get, channel, full || !usable(slug) ? [] : old?.items);
      await browser.storage.local.set({ [keyOf(slug)]: withFirstSeen(next, old) });
    } catch (e) {
      failed++;
      log('could not read', slug, e);
    }
  }
  return failed;
}

/**
 * The YouTube clip that matches an episode you're playing. A preview shown to people
 * without a subscription is shorter than the episode, and doesn't count.
 */
export async function nebulaProgressVideo(slug: string, duration: number): Promise<string | undefined> {
  const got = await browser.storage.local.get(null);
  for (const [key, val] of Object.entries(got)) {
    if (!key.startsWith('nebulaEpisodes:')) {
      continue;
    }
    const e = (val as NebulaEpisodes).items.find((i) => i.slug === slug);
    if (e?.duration && duration < e.duration * 0.9) {
      return undefined;
    }
  }
  return Object.entries((got.nebulaMatches as NebulaMatches | undefined)?.clips ?? {}).find(
    ([, c]) => c.slug === slug,
  )?.[0];
}

/** Your play on Nebula as a play of the matching YouTube clip, if there is one. */
export async function nebulaPlay(slug: string, at: number, duration: number): Promise<WatchEvent | undefined> {
  const videoId = await nebulaProgressVideo(slug, duration);
  if (!videoId) {
    return undefined;
  }
  for (const { clips } of collect(await browser.storage.local.get(null)).values()) {
    const v = clips.get(videoId);
    if (v) {
      return {
        videoId,
        at,
        isShort: false,
        title: v.title,
        channelName: v.channelName,
        channelId: v.channelId,
        duration: v.duration,
        via: 'nebula',
      };
    }
  }
  return undefined;
}

/** Your Nebula history as last read, stored under "nebulaHistory". */
interface NebulaHistory {
  fetchedAt: number;
  plays: Record<string, NebulaPlay>;
}

/** Merges the stored Nebula plays into your history. Call it in turn with other history writes. */
export async function applyNebulaHistory(): Promise<number> {
  const got = await browser.storage.local.get(['nebulaHistory', 'nebulaMatches']);
  const plays = Object.values((got.nebulaHistory as NebulaHistory | undefined)?.plays ?? {});
  if (!plays.length) {
    return 0;
  }
  const { videos, order } = await loadAll();
  const next = applyPlays(
    videos,
    order,
    plays,
    (got.nebulaMatches as NebulaMatches | undefined) ?? { channels: {}, clips: {} },
    Date.now(),
  );
  if (!next) {
    return 0;
  }
  await browser.storage.local.set(next);
  return next.order.length - order.length;
}

/**
 * Reads your Nebula history through `read`, which asks a nebula.tv tab, and stores it.
 * `inTurn` is the queue that all history writes go through.
 */
export async function fetchNebulaHistory(
  full: boolean,
  read: (known: Record<string, number>, full: boolean) => Promise<NebulaHistoryRead>,
  inTurn: InTurn,
): Promise<NebulaHistoryRead> {
  const stored = async () =>
    (await browser.storage.local.get('nebulaHistory')).nebulaHistory as NebulaHistory | undefined;
  const old = await stored();
  const known = Object.fromEntries(Object.values(old?.plays ?? {}).map((p) => [p.slug, p.at]));
  // The first time there's nothing to stop at, so it reads everything.
  const got = await read(known, full || !old);
  if (got.follows) {
    await browser.storage.local.set({
      nebulaFollows: { fetchedAt: Date.now(), channels: got.follows } satisfies NebulaFollows,
    });
  }
  if (got.signedIn) {
    await inTurn(async () => {
      // You restored a backup meanwhile: leave that as it is. The next sync reads what it lacks.
      if ((await stored())?.fetchedAt !== old?.fetchedAt) {
        return;
      }
      const plays = { ...old?.plays };
      for (const p of got.plays) {
        plays[p.slug] = p;
      }
      await browser.storage.local.set({ nebulaHistory: { fetchedAt: Date.now(), plays } satisfies NebulaHistory });
    });
  }
  return got;
}
