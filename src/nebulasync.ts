// Background side of Nebula: reads Nebula's public channel and episode lists
// (no sign-in) and works out which of your YouTube clips are there too.
import type { ChannelUploads, Likes, StoredRelated, StoredVideo, SubsFeed, Subscriptions, WatchEvent } from './messages.ts';
import type { HistoryItem } from './parse.ts';
import { channelKey } from './channels.ts';
import { applyPlays, nebulaOnlySlug, type NebulaPlay } from './nebulahistory.ts';
import type { NebulaHistoryRead } from './nebularead.ts';
import { clearBusy, setBusy } from './busy.ts';
import { loadAll } from './storage.ts';
import { agoToTime } from './dates.ts';
import { channelMatcher, matchClips, type Clip, type NebulaChannel, type NebulaDirectory, type NebulaEpisode, type NebulaEpisodes, type NebulaMatches, type NebulaOverrides } from './nebula.ts';

const API = 'https://content.api.nebula.app';
export const NEBULA_ORIGINS = { origins: ['https://nebula.tv/*', `${API}/*`] };
const DIRECTORY_MS = 24 * 60 * 60 * 1000;
const EPISODES_MS = 60 * 60 * 1000;
const PAGE_DELAY_MS = 250;
const MAX_PAGES = 40;

const log = (...args: unknown[]) => console.log('[Tubarium] Nebula:', ...args);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(url: string): Promise<{ results: any[]; next: string | null }> {
  // Only ever follow the API's own "next" links.
  if (!url.startsWith(`${API}/`)) throw new Error('Unexpected address from Nebula.');
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`Nebula answered ${res.status}.`);
  const page = await res.json();
  if (!Array.isArray(page?.results)) throw new Error('Nebula’s answer had an unexpected format.');
  return page;
}

async function readDirectory(): Promise<NebulaDirectory> {
  const channels: NebulaChannel[] = [];
  let url: string | null = `${API}/video_channels/?page_size=100`;
  for (let n = 0; url && n < MAX_PAGES; n++) {
    const page = await api(url);
    for (const c of page.results) if (c.id && c.slug && c.title) channels.push({ id: c.id, slug: c.slug, title: c.title, aliases: c.slug_aliases ?? [] });
    url = page.next;
    if (url) await pause(PAGE_DELAY_MS);
  }
  return { fetchedAt: Date.now(), channels };
}

/** Newest first. Stops once it reaches episodes in `known`. */
async function readEpisodes(channel: NebulaChannel, known: NebulaEpisode[]): Promise<NebulaEpisodes> {
  const old = new Map(known.map((e) => [e.slug, e]));
  const fresh: NebulaEpisode[] = [];
  let url: string | null = `${API}/video_channels/${encodeURIComponent(channel.id)}/video_episodes/?ordering=-published_at&page_size=100`;
  for (let n = 0; url && n < MAX_PAGES; n++) {
    const page = await api(url);
    for (const e of page.results) {
      if (e.slug && e.title) fresh.push({ slug: e.slug, title: e.title, duration: e.duration || undefined, publishedAt: Date.parse(e.published_at) || undefined });
    }
    if (page.results.some((e) => old.has(e.slug))) break;
    url = page.next;
    if (url) await pause(PAGE_DELAY_MS);
  }
  for (const e of fresh) old.delete(e.slug);
  return { fetchedAt: Date.now(), items: [...fresh, ...old.values()] };
}

interface KnownChannel {
  name?: string;
  clips: Map<string, Clip & HistoryItem>;
}

/** Every YouTube channel and clip the extension has seen, from all its lists. */
function collect(got: Record<string, unknown>): Map<string, KnownChannel> {
  const videos = Object.values((got.videos as Record<string, StoredVideo> | undefined) ?? {});
  const subs = (got.subscriptions as Subscriptions | undefined)?.channels ?? [];
  const idByName = new Map<string, string>();
  for (const v of videos) if (v.channelId && v.channelName) idByName.set(v.channelName, v.channelId);
  for (const c of subs) idByName.set(c.name, c.channelId);

  const out = new Map<string, KnownChannel>();
  const channel = (key: string, name?: string) => {
    let c = out.get(key);
    if (!c) out.set(key, (c = { clips: new Map() }));
    c.name ??= name;
    return c;
  };
  for (const c of subs) channel(c.channelId, c.name);
  const add = (v: HistoryItem & { publishedAt?: number }, seenAt: number) => {
    if (nebulaOnlySlug(v.videoId)) return;
    const channelId = v.channelId ?? idByName.get(v.channelName ?? '');
    const key = channelKey({ channelId, channelName: v.channelName });
    if (!key) return;
    const c = channel(key, v.channelName);
    const publishedAt = v.publishedAt ?? agoToTime(v.publishedText, seenAt);
    const prev = c.clips.get(v.videoId);
    // Prefer the listing that says when it was posted.
    if (!prev || (!prev.publishedAt && publishedAt)) c.clips.set(v.videoId, { ...v, channelId, duration: v.duration ?? prev?.duration, publishedAt });
  };
  const feed = got.subsFeed as SubsFeed | undefined;
  for (const v of feed?.items ?? []) add(v, feed!.fetchedAt);
  for (const [k, val] of Object.entries(got)) {
    if (!k.startsWith('channel:')) continue;
    const c = val as ChannelUploads;
    for (const v of c.items) add({ ...v, channelId: v.channelId ?? c.channelId, channelName: v.channelName ?? c.channelName }, c.fetchedAt);
  }
  const related = got.discoverRelated as StoredRelated | undefined;
  for (const s of related?.sets ?? []) for (const v of s.items) add(v, related!.fetchedAt);
  const likes = got.likes as Likes | undefined;
  for (const v of Object.values(likes?.videos ?? {})) add(v, likes!.fetchedAt);
  for (const v of videos) add(v, v.lastSeenAt);
  return out;
}

function matchChannels(known: Map<string, KnownChannel>, dir: NebulaDirectory, overrides: NebulaOverrides): Map<string, NebulaChannel> {
  const find = channelMatcher(dir.channels);
  const bySlug = new Map(dir.channels.map((c) => [c.slug, c]));
  const out = new Map<string, NebulaChannel>();
  for (const [key, { name }] of known) {
    const own = overrides[key];
    const hit = own === null ? undefined : own ? bySlug.get(own) : name ? find(name) : undefined;
    if (hit) out.set(key, hit);
  }
  return out;
}

/** Works out the matches from what's stored, and saves them if they changed. */
async function rematch(): Promise<void> {
  const got = await browser.storage.local.get(null);
  const dir = got.nebula as NebulaDirectory | undefined;
  if (!dir) return;
  const known = collect(got);
  const matches: NebulaMatches = { channels: {}, clips: {} };
  for (const [key, neb] of matchChannels(known, dir, (got.nebulaOverrides as NebulaOverrides | undefined) ?? {})) {
    matches.channels[key] = neb.slug;
    const episodes = (got[`nebulaEpisodes:${neb.slug}`] as NebulaEpisodes | undefined)?.items ?? [];
    for (const [videoId, e] of matchClips([...known.get(key)!.clips.values()], episodes)) matches.clips[videoId] = { slug: e.slug, title: e.title };
  }
  if (JSON.stringify(matches) !== JSON.stringify(got.nebulaMatches)) await browser.storage.local.set({ nebulaMatches: matches });
}

let timer: ReturnType<typeof setTimeout> | undefined;
let syncing: Promise<void> | undefined;

/** Matches again shortly, once a burst of storage changes has settled, fetching episodes for channels that are new to it. */
export function rematchSoon(): void {
  clearTimeout(timer);
  timer = setTimeout(() => void syncNebula(false).catch((e) => log(e)), 1000);
}

/** Refreshes the Nebula lists that are out of date, then matches. One run at a time. */
export function syncNebula(full: boolean): Promise<void> {
  // A request during a run waits for it, then runs with what has changed since.
  const run = (syncing ?? Promise.resolve()).catch(() => {}).then(() => doSync(full));
  syncing = run;
  return run;
}

async function doSync(full: boolean): Promise<void> {
  if (!(await browser.permissions.contains(NEBULA_ORIGINS))) return;
  const got = await browser.storage.local.get(null);
  let dir = got.nebula as NebulaDirectory | undefined;
  try {
    if (full || !dir || Date.now() - dir.fetchedAt > DIRECTORY_MS) {
      setBusy('nebula', 'Reading Nebula’s channel list…');
      dir = await readDirectory();
      await browser.storage.local.set({ nebula: dir });
      log('channels on Nebula', dir.channels.length);
    }
    const mine = matchChannels(collect(got), dir, (got.nebulaOverrides as NebulaOverrides | undefined) ?? {});
    let read = 0;
    for (const channel of new Map([...mine.values()].map((c) => [c.slug, c])).values()) {
      const key = `nebulaEpisodes:${channel.slug}`;
      const old = got[key] as NebulaEpisodes | undefined;
      if (!full && old && Date.now() - old.fetchedAt < EPISODES_MS) continue;
      setBusy('nebula', `Reading ${channel.title}’s clips on Nebula…`);
      try {
        await browser.storage.local.set({ [key]: await readEpisodes(channel, full ? [] : (old?.items ?? [])) });
        read++;
      } catch (e) {
        log('could not read', channel.slug, e);
      }
      await pause(PAGE_DELAY_MS);
    }
    if (read) log('read clips of', read, 'channels;', mine.size, 'of your channels are on Nebula');
  } finally {
    // Even if Nebula couldn't be reached, match against what's stored.
    await rematch().finally(() => clearBusy('nebula'));
  }
}

/**
 * The YouTube clip that matches an episode you're playing. A preview shown to people
 * without a subscription is shorter than the episode, and doesn't count.
 */
export async function nebulaProgressVideo(slug: string, duration: number): Promise<string | undefined> {
  const got = await browser.storage.local.get(null);
  for (const [key, val] of Object.entries(got)) {
    if (!key.startsWith('nebulaEpisodes:')) continue;
    const e = (val as NebulaEpisodes).items.find((i) => i.slug === slug);
    if (e?.duration && duration < e.duration * 0.9) return undefined;
  }
  return Object.entries((got.nebulaMatches as NebulaMatches | undefined)?.clips ?? {}).find(([, c]) => c.slug === slug)?.[0];
}

/** Your play on Nebula as a play of the matching YouTube clip, if there is one. */
export async function nebulaPlay(slug: string, at: number, duration: number): Promise<WatchEvent | undefined> {
  const videoId = await nebulaProgressVideo(slug, duration);
  if (!videoId) return undefined;
  for (const { clips } of collect(await browser.storage.local.get(null)).values()) {
    const v = clips.get(videoId);
    if (v) return { videoId, at, isShort: false, title: v.title, channelName: v.channelName, channelId: v.channelId, duration: v.duration, via: 'nebula' };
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
  if (!plays.length) return 0;
  const { videos, order } = await loadAll();
  const next = applyPlays(videos, order, plays, (got.nebulaMatches as NebulaMatches | undefined) ?? { channels: {}, clips: {} }, Date.now());
  if (!next) return 0;
  await browser.storage.local.set(next);
  return next.order.length - order.length;
}

/** Reads your Nebula history through `read`, which asks a nebula.tv tab, and stores it. */
export async function fetchNebulaHistory(full: boolean, read: (known: Record<string, number>, full: boolean) => Promise<NebulaHistoryRead>): Promise<NebulaHistoryRead> {
  const old = (await browser.storage.local.get('nebulaHistory')).nebulaHistory as NebulaHistory | undefined;
  const known = Object.fromEntries(Object.values(old?.plays ?? {}).map((p) => [p.slug, p.at]));
  // The first time there's nothing to stop at, so it reads everything.
  const got = await read(known, full || !old);
  if (got.signedIn) {
    const plays = { ...old?.plays };
    for (const p of got.plays) plays[p.slug] = p;
    await browser.storage.local.set({ nebulaHistory: { fetchedAt: Date.now(), plays } satisfies NebulaHistory });
  }
  return got;
}
