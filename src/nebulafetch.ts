// Asks Nebula for its lists without asking too often: new clips of all channels come in
// one list, and when Nebula says to slow down, the request waits and is sent again.
// Nothing here uses browser APIs except fetch, so it's unit-tested in Node.
import { EPISODES_VERSION, type NebulaChannel, type NebulaEpisode, type NebulaEpisodes } from './nebula.ts';

export const API = 'https://content.api.nebula.app';
const DAY = 24 * 60 * 60 * 1000;
const PAGE_SIZE = 100;
const MAX_PAGES = 40;
/**
 * Nebula refused requests at roughly 30 a minute (tested 28 Dec 2026).
 * A few may go quickly, the rest keep below that.
 */
const QUICK_REQUESTS = 10;
const QUICK_GAP_MS = 250;
const SLOW_GAP_MS = 3500;
const WINDOW_MS = 60_000;
const MAX_TRIES = 4;
const MAX_WAIT_MS = 90_000;
/** All of Nebula publishes about 16 clips a day; only used to choose the cheapest way to catch up. */
const CLIPS_PER_DAY = 16;
/**
 * Look back a little further than needed, for clips that show up after their
 * official time or are renamed soon after.
 */
const OVERLAP_MS = 3 * DAY;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * How long a "too many requests" answer asks us to wait.
 * Pages on nebula.tv can't see the header, so the text counts too.
 */
async function askedToWait(res: Response): Promise<number> {
  let seconds = Number(res.headers.get('retry-after'));
  if (!seconds) {
    try {
      seconds = Number((await res.text()).match(/in (\d+) second/)?.[1]);
    } catch {
      // The text couldn't be read either.
    }
  }
  return ((seconds || 20) + 1) * 1000;
}

/** Sends a request, and sends it again after the wait Nebula asks for if it answers "too many requests". */
export async function patiently(
  send: () => Promise<Response>,
  onWait: (ms: number) => void = () => {},
  wait = sleep,
): Promise<Response> {
  for (let n = 1; ; n++) {
    const res = await send();
    if (res.status !== 429 || n >= MAX_TRIES) {
      return res;
    }
    const ms = await askedToWait(res);
    if (ms > MAX_WAIT_MS) {
      return res;
    }
    onWait(ms);
    await wait(ms);
  }
}

/** What Nebula's lists of channels and clips hold, as far as it's used here. */
export interface NebulaItem {
  id?: string;
  slug?: string;
  title?: string;
  /** Seconds. */
  duration?: number;
  published_at?: string;
  /** Channels only. */
  slug_aliases?: string[];
  /** Clips only. */
  channel_slug?: string;
  channel_slugs?: string[];
  images?: { thumbnail?: { src?: string } };
  attributes?: string[];
}

interface Page {
  results: NebulaItem[];
  next: string | null;
}
export type Get = (url: string) => Promise<Page>;

/** A reader that spaces its requests out. */
export function nebulaReader(
  onWait: (ms: number) => void,
  deps = { fetch: ((url, init) => fetch(url, init)) as typeof fetch, wait: sleep, now: Date.now },
): Get {
  let sent: number[] = [];
  const spaced = async (url: string, init: RequestInit) => {
    const now = deps.now();
    sent = sent.filter((t) => now - t < WINDOW_MS);
    const gap = sent.length < QUICK_REQUESTS ? QUICK_GAP_MS : SLOW_GAP_MS;
    const due = (sent.at(-1) ?? -Infinity) + gap - now;
    if (due > 0) {
      await deps.wait(due);
    }
    sent.push(deps.now());
    return deps.fetch(url, init);
  };
  return async (url) => {
    // Only ever follow the API's own "next" links.
    if (!url.startsWith(`${API}/`)) {
      throw new Error('Unexpected address from Nebula.');
    }
    // With "no-cache", Firefox sends the ETag of the copy it has,
    // and Nebula answers with nothing if that's still right.
    const res = await patiently(() => spaced(url, { credentials: 'omit', cache: 'no-cache' }), onWait, deps.wait);
    if (!res.ok) {
      throw new Error(`Nebula answered ${res.status}.`);
    }
    const page = (await res.json()) as Page | undefined;
    if (!page || !Array.isArray(page.results)) {
      throw new Error('Nebula’s answer had an unexpected format.');
    }
    return page;
  };
}

/** An address for a small version of one of Nebula's images. */
export function nebulaThumb(src: unknown): string | undefined {
  if (typeof src !== 'string' || !src.startsWith('https://')) {
    return undefined;
  }
  return `${src.split('?')[0]}?format=jpeg&width=400`;
}

/** How Nebula marks what's not on YouTube. Its "is_nebula_first" stays on after the clip has come to YouTube. */
const EXCLUSIVE = ['is_nebula_original', 'is_nebula_plus'];

export function toChannel(c: NebulaItem | undefined): NebulaChannel | undefined {
  if (!c?.id || !c.slug || !c.title) {
    return undefined;
  }
  return { id: c.id, slug: c.slug, title: c.title, aliases: c.slug_aliases ?? [] };
}

function toEpisode(e: NebulaItem | undefined): NebulaEpisode | undefined {
  if (!e?.slug || !e.title) {
    return undefined;
  }
  return {
    slug: e.slug,
    title: e.title,
    duration: e.duration || undefined,
    publishedAt: Date.parse(e.published_at ?? '') || undefined,
    thumbnail: nebulaThumb(e.images?.thumbnail?.src),
    exclusive: e.attributes?.some((a) => EXCLUSIVE.includes(a)) || undefined,
  };
}

export async function readDirectory(
  get: Get,
  now = Date.now,
): Promise<{ fetchedAt: number; channels: NebulaChannel[] }> {
  const fetchedAt = now();
  const channels: NebulaChannel[] = [];
  let url: string | null = `${API}/video_channels/?page_size=${PAGE_SIZE}`;
  for (let n = 0; url && n < MAX_PAGES; n++) {
    const page: Page = await get(url);
    channels.push(...page.results.map(toChannel).filter((c) => c !== undefined));
    url = page.next;
  }
  return { fetchedAt, channels };
}

/** New versions of clips replace old ones; newest first. */
function merge(fresh: NebulaEpisode[], old: NebulaEpisode[]): NebulaEpisode[] {
  const slugs = new Set(fresh.map((e) => e.slug));
  return [...fresh, ...old.filter((e) => !slugs.has(e.slug))].sort(
    (a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0),
  );
}

/** One channel's clips. Stops once it reaches clips in `known`; without any, it reads them all. */
export async function readChannel(
  get: Get,
  channel: NebulaChannel,
  known: NebulaEpisode[] = [],
  now = Date.now,
): Promise<NebulaEpisodes> {
  const fetchedAt = now();
  const old = new Set(known.map((e) => e.slug));
  const fresh: NebulaEpisode[] = [];
  let url: string | null =
    `${API}/video_channels/${encodeURIComponent(channel.id)}` +
    `/video_episodes/?ordering=-published_at&page_size=${PAGE_SIZE}`;
  for (let n = 0; url && n < MAX_PAGES; n++) {
    const page: Page = await get(url);
    for (const r of page.results) {
      const e = toEpisode(r);
      if (e) {
        fresh.push(e);
      }
    }
    if (page.results.some((e) => !!e.slug && old.has(e.slug))) {
      break;
    }
    url = page.next;
  }
  return { v: EPISODES_VERSION, fetchedAt, items: merge(fresh, known) };
}

/**
 * The cheapest way to catch up: one list of everything new on Nebula since `since`, except for
 * channels last read so long ago that asking for them alone (`alone`) takes fewer requests.
 */
export function planCatchUp(lastRead: Record<string, number>, now: number): { since?: number; alone: string[] } {
  // Longest ago first: leaving out the first k channels lets the list start later.
  const byAge = Object.entries(lastRead).sort((a, b) => a[1] - b[1]);
  let best = { requests: byAge.length, k: byAge.length };
  byAge.forEach(([, at], k) => {
    const days = (Math.max(0, now - at) + OVERLAP_MS) / DAY;
    const pages = Math.ceil((days * CLIPS_PER_DAY) / PAGE_SIZE);
    if (pages <= MAX_PAGES / 2 && k + pages < best.requests) {
      best = { requests: k + pages, k };
    }
  });
  return {
    since: best.k < byAge.length ? byAge[best.k][1] - OVERLAP_MS : undefined,
    alone: byAge.slice(0, best.k).map(([slug]) => slug),
  };
}

/**
 * Everything published on Nebula since `since`, by channel slug. Throws if it can't read all of
 * it, so a channel is never marked as up to date with clips missing.
 */
export async function readNewClips(get: Get, since: number): Promise<Map<string, NebulaEpisode[]>> {
  const out = new Map<string, NebulaEpisode[]>();
  let url: string | null =
    `${API}/video_episodes/?ordering=-published_at&page_size=${PAGE_SIZE}&` +
    `published_at_after=${encodeURIComponent(new Date(since).toISOString())}`;
  for (let n = 0; url; n++) {
    if (n >= MAX_PAGES) {
      throw new Error('Nebula’s list of new clips was longer than expected.');
    }
    const page: Page = await get(url);
    for (const r of page.results) {
      const e = toEpisode(r);
      if (!e) {
        continue;
      }
      // A clip can be on more than one channel.
      for (const slug of new Set([r.channel_slug, ...(r.channel_slugs ?? [])])) {
        if (slug) {
          out.set(slug, [...(out.get(slug) ?? []), e]);
        }
      }
    }
    // In case Nebula ever stops understanding published_at_after: the list is newest first.
    if (page.results.some((r) => Date.parse(r.published_at ?? '') < since)) {
      break;
    }
    url = page.next;
  }
  return out;
}

export function withNewClips(
  old: NebulaEpisodes,
  fresh: NebulaEpisode[] | undefined,
  fetchedAt: number,
): NebulaEpisodes {
  return { v: old.v, fetchedAt, items: fresh?.length ? merge(fresh, old.items) : old.items };
}

/** Remembers when each clip turned up. In a channel's first list nothing is new. */
export function withFirstSeen(next: NebulaEpisodes, old: NebulaEpisodes | undefined): NebulaEpisodes {
  if (!old) {
    return next;
  }
  const before = new Map(old.items.map((e) => [e.slug, e]));
  return {
    ...next,
    items: next.items.map((e) => {
      const prev = before.get(e.slug);
      const firstSeenAt = prev ? prev.firstSeenAt : next.fetchedAt;
      return firstSeenAt ? { ...e, firstSeenAt } : e;
    }),
  };
}
