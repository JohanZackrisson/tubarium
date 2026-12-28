// Matches YouTube channels and clips to Nebula. Nebula doesn't say which YouTube
// channel or video something corresponds to, so channels are matched by name and
// clips by title, length and date. Pure functions, unit-tested in Node.

export interface NebulaChannel {
  id: string;
  slug: string;
  title: string;
  aliases?: string[];
}

/** The channels you follow on Nebula, as last read, stored under "nebulaFollows". */
export interface NebulaFollows {
  fetchedAt: number;
  channels: NebulaChannel[];
}

export interface NebulaEpisode {
  slug: string;
  title: string;
  /** Seconds. */
  duration?: number;
  publishedAt?: number;
  thumbnail?: string;
  /** Nebula says it's not on YouTube: one of its originals, or an extra or longer version for its subscribers. */
  exclusive?: true;
  /** When this clip turned up in a list we already had. */
  firstSeenAt?: number;
}

/** Stored under "nebula". */
export interface NebulaDirectory {
  fetchedAt: number;
  channels: NebulaChannel[];
}

export const EPISODES_VERSION = 2;

/** Stored under "nebulaEpisodes:<channel slug>", newest first. */
export interface NebulaEpisodes {
  /** EPISODES_VERSION when it was written. Older lists lack some of what's needed, and are read again. */
  v?: number;
  fetchedAt: number;
  items: NebulaEpisode[];
}

/** Stored under "nebulaMatches". */
export interface NebulaMatches {
  /** YouTube channel key -> Nebula channel slug. */
  channels: Record<string, string>;
  /** YouTube video id -> the same clip on Nebula. */
  clips: Record<string, { slug: string; title: string }>;
}

/** Your own corrections, stored under "nebulaOverrides": channel key -> Nebula slug, or null for "not on Nebula". */
export type NebulaOverrides = Record<string, string | null>;

/** Which clips are the same, said by you. Stored under "nebulaPairs": Nebula slug -> YouTube id, or null for "none". */
export type NebulaPairs = Record<string, string | null>;

/** Clips without a YouTube version, stored under "nebulaOnly": channel key -> clips, newest first. */
export type NebulaOnly = Record<string, NebulaOnlyClip[]>;
export interface NebulaOnlyClip extends NebulaEpisode {
  /** Nebula has it first; it will probably come to YouTube too. */
  early?: true;
}

const DAY = 86_400_000;
/**
 * Creators often post on Nebula first, up to a month or so before YouTube.
 * A clip older than this that Nebula doesn't call its own is on YouTube, if need be under another title.
 */
const EARLY_MS = 45 * DAY;

export function nebulaVideoUrl(slug: string): string {
  return `https://nebula.tv/videos/${encodeURIComponent(slug)}`;
}

export function nebulaChannelUrl(slug: string): string {
  return `https://nebula.tv/${encodeURIComponent(slug)}`;
}

function squash(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
}

const GENERIC = /\b(productions?|official|channel|tv|videos)\b/gi;

/** A name as written, without [brackets], and without words like "Productions". */
function nameForms(name: string): string[] {
  const plain = name.replace(/\[[^\]]*\]/g, ' ');
  const short = squash(plain.replace(GENERIC, ' '));
  return [...new Set([squash(name), squash(plain), ...(short.length >= 4 ? [short] : [])])].filter(Boolean);
}

/** Nicknames such as "ext" or "hai" are too short to say it's the same channel. */
const MIN_NICKNAME = 5;

/** Returns a function that finds the Nebula channel for a YouTube channel name. */
export function channelMatcher(channels: NebulaChannel[]): (name: string) => NebulaChannel | undefined {
  const exact = new Map<string, NebulaChannel>();
  const loose = new Map<string, NebulaChannel | null>();
  for (const c of channels) {
    exact.set(squash(c.title), c);
  }
  for (const c of channels) {
    // Series such as "Tom Scott: England" can have the creator's bare name as their address.
    const series = /[:—]/.test(c.title);
    const nicknames = series ? [] : [c.slug, ...(c.aliases ?? [])].map(squash);
    const names = [...nameForms(c.title), ...nicknames.filter((n) => n.length >= MIN_NICKNAME)];
    // A loose name that fits two channels is no use.
    for (const n of new Set(names)) {
      loose.set(n, loose.has(n) ? null : c);
    }
  }
  return (name) => {
    for (const n of nameForms(name)) {
      const hit = exact.get(n) ?? loose.get(n);
      if (hit) {
        return hit;
      }
    }
    return undefined;
  };
}

/** "12:34" or "1:02:03" → seconds. */
export function parseDuration(text: string | undefined): number | undefined {
  if (!text || !/^\d+(:\d{1,2}){1,2}$/.test(text.trim())) {
    return undefined;
  }
  return text.trim().split(':').reduce((n, p) => n * 60 + Number(p), 0);
}

export interface Clip {
  videoId: string;
  title: string;
  isShort?: boolean;
  duration?: string;
  /** Latest time it can have been published; YouTube rounds "3 weeks ago" down. */
  publishedAt?: number;
  /** "3 weeks ago"; its unit says how rough publishedAt is. */
  publishedText?: string;
}

function roughness(text: string | undefined): number {
  const unit = text?.toLowerCase().match(/\d+\s+([a-zåäö]+)/)?.[1] ?? '';
  if (/^(y|å)/.test(unit)) {
    return 366 * DAY;
  }
  if (/^(mo|mån)/.test(unit)) {
    return 32 * DAY;
  }
  if (/^(w|v)/.test(unit)) {
    return 7 * DAY;
  }
  return DAY;
}

/** How many days apart the two were posted at least, or undefined if a date is missing. */
function daysApart(v: Clip, e: NebulaEpisode): number | undefined {
  if (!v.publishedAt || !e.publishedAt) {
    return undefined;
  }
  const earliest = v.publishedAt - roughness(v.publishedText);
  if (e.publishedAt > v.publishedAt) {
    return (e.publishedAt - v.publishedAt) / DAY;
  }
  return e.publishedAt < earliest ? (earliest - e.publishedAt) / DAY : 0;
}

const STOP = new Set(
  (
    'the and for are was were why how what this that with from your you its has have had just not but can ' +
    'does did is it in of to on at an a s t'
  ).split(' '),
);

function words(title: string): Set<string> {
  const all =
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/['’]/g, '')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(all.filter((w) => !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));
}

/** Whether two titles are the same but for capitals, spaces and punctuation. */
export function sameTitle(a: string, b: string): boolean {
  return squash(a) === squash(b) && squash(a).length > 0;
}

/**
 * How sure we are that a clip and an episode of the same creator are the same
 * video, or 0. The Nebula cut usually lacks the sponsor segment, so it's often a
 * minute or two shorter, and titles are often reworded.
 */
function score(
  v: Clip,
  vWords: Set<string>,
  vSecs: number | undefined,
  e: NebulaEpisode,
  eWords: Set<string>,
  weight: (w: string) => number,
): number {
  const longer = vSecs !== undefined && e.duration ? vSecs - e.duration : undefined;
  const lengthFits = longer === undefined ? undefined : longer >= -60 && longer <= Math.max(150, vSecs! * 0.15);
  if (sameTitle(v.title, e.title)) {
    return lengthFits === false && Math.abs(longer!) > Math.max(600, vSecs! * 0.4) ? 0 : 10;
  }
  // Extras for Nebula's subscribers are often named after the clip they go with.
  if (!lengthFits || e.exclusive) {
    return 0;
  }

  const days = daysApart(v, e);
  if (days !== undefined && days > 10) {
    return 0;
  }
  let shared = 0;
  let count = 0;
  for (const w of vWords) {
    if (!eWords.has(w)) {
      continue;
    }
    shared += weight(w);
    count++;
  }
  const total = (ws: Set<string>) => [...ws].reduce((n, w) => n + weight(w), 0);
  const smaller = Math.min(total(vWords), total(eWords));
  const overlap = smaller ? shared / smaller : 0;
  // Without a date to back it up, reworded titles must agree on nearly everything.
  if (days === undefined) {
    return count >= 3 && overlap >= 0.8 ? 3 + overlap : 0;
  }
  if (count >= 2 && overlap >= 0.5) {
    return 3 + overlap - days / 20;
  }
  if (count >= 1 && overlap >= 0.25 && days <= 3) {
    return 1 + overlap - days / 20;
  }
  return 0;
}

/**
 * For clips with completely different titles: what's left on both sites, if exactly one
 * clip fits by length and date. `episodes` are ones that must be on YouTube somewhere;
 * one from before `since` is left out, as its YouTube version may be further back than we've read.
 */
function matchLeftovers(clips: Clip[], episodes: NebulaEpisode[], since: number): [Clip, NebulaEpisode][] {
  const fits = (v: Clip, e: NebulaEpisode) => {
    const secs = parseDuration(v.duration);
    if (!secs || !e.duration || roughness(v.publishedText) > 32 * DAY) {
      return false;
    }
    const longer = secs - e.duration;
    const days = daysApart(v, e);
    return longer >= -60 && longer <= 150 && days !== undefined && days <= 10;
  };
  const out: [Clip, NebulaEpisode][] = [];
  for (const e of episodes) {
    if (e.publishedAt! < since) {
      continue;
    }
    const found = clips.filter((v) => fits(v, e));
    if (found.length === 1 && episodes.filter((other) => fits(found[0], other)).length === 1) {
      out.push([found[0], e]);
    }
  }
  return out;
}

/**
 * Pairs a channel's YouTube clips with its Nebula episodes: yours first,
 * then the best pairs, each episode used once.
 */
export function matchClips(
  clips: Clip[],
  episodes: NebulaEpisode[],
  now: number,
  yours: NebulaPairs = {},
): Map<string, NebulaEpisode> {
  const out = new Map<string, NebulaEpisode>();
  const known = new Set(clips.map((v) => v.videoId));
  for (const e of episodes) {
    const videoId = yours[e.slug];
    if (videoId && known.has(videoId)) {
      out.set(videoId, e);
    }
  }
  const open = episodes.filter((e) => yours[e.slug] === undefined);
  const eps = open.map((e) => ({ e, words: words(e.title) }));
  const seenIn = new Map<string, number>();
  for (const { words: ws } of eps) {
    for (const w of ws) {
      seenIn.set(w, (seenIn.get(w) ?? 0) + 1);
    }
  }
  // A word the channel uses in every title says little.
  const weight = (w: string) => 1 / (1 + Math.log2(seenIn.get(w) ?? 1));
  const pairs: { v: Clip; e: NebulaEpisode; s: number }[] = [];
  for (const v of clips) {
    if (v.isShort || !v.title) {
      continue;
    }
    const vWords = words(v.title);
    const secs = parseDuration(v.duration);
    for (const { e, words: eWords } of eps) {
      const s = score(v, vWords, secs, e, eWords, weight);
      if (s) {
        pairs.push({ v, e, s });
      }
    }
  }
  pairs.sort((a, b) => b.s - a.s);
  const used = new Set<string>();
  for (const { v, e } of pairs) {
    if (out.has(v.videoId) || used.has(e.slug)) {
      continue;
    }
    out.set(v.videoId, e);
    used.add(e.slug);
  }
  const left = matchLeftovers(
    clips.filter((v) => !v.isShort && !out.has(v.videoId)),
    open.filter((e) => !used.has(e.slug) && !e.exclusive && !!e.publishedAt && now - e.publishedAt > EARLY_MS),
    Math.min(...clips.map((v) => v.publishedAt).filter((t) => t !== undefined)),
  );
  for (const [v, e] of left) {
    out.set(v.videoId, e);
  }
  return out;
}

/** A stretch of time in which we know all of a channel's YouTube uploads (ms). */
export interface Span {
  from: number;
  to: number;
}

/**
 * The clips of a Nebula channel that aren't on YouTube: the ones Nebula calls its own, and new ones that
 * YouTube didn't have yet when we last looked. `taken` holds the slugs of clips with a YouTube version.
 */
export function nebulaOnlyClips(
  episodes: NebulaEpisode[],
  taken: Set<string>,
  uploadsKnown: Span[],
  now: number,
  yours: NebulaPairs = {},
): NebulaOnlyClip[] {
  const out: NebulaOnlyClip[] = [];
  for (const e of episodes) {
    if (taken.has(e.slug) || typeof yours[e.slug] === 'string') {
      continue;
    }
    const at = e.publishedAt;
    if (e.exclusive || yours[e.slug] === null) {
      out.push(e);
    } else if (at && now - at <= EARLY_MS && uploadsKnown.some((s) => at >= s.from && at <= s.to)) {
      out.push({ ...e, early: true });
    }
  }
  return out;
}

/** Puts clips into a list that's newest first, each before the first one that was posted earlier. */
export function mergeByDate<T extends { publishedAt?: number }>(list: T[], extra: T[]): T[] {
  const out = [...list];
  for (const x of extra) {
    const i = out.findIndex((v) => !!v.publishedAt && v.publishedAt < (x.publishedAt ?? 0));
    out.splice(i < 0 ? out.length : i, 0, x);
  }
  return out;
}
