// Matches YouTube channels and clips to Nebula. Nebula doesn't say which YouTube
// channel or video something corresponds to, so channels are matched by name and
// clips by title, length and date. Pure functions, unit-tested in Node.

export interface NebulaChannel {
  id: string;
  slug: string;
  title: string;
  aliases?: string[];
}

export interface NebulaEpisode {
  slug: string;
  title: string;
  /** Seconds. */
  duration?: number;
  publishedAt?: number;
}

/** Stored under "nebula". */
export interface NebulaDirectory {
  fetchedAt: number;
  channels: NebulaChannel[];
}

/** Stored under "nebulaEpisodes:<channel slug>", newest first. */
export interface NebulaEpisodes {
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

const DAY = 86_400_000;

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
    const names = [...nameForms(c.title), ...(series ? [] : [c.slug, ...(c.aliases ?? [])].map(squash))];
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
  const sameTitle = squash(v.title) === squash(e.title) && squash(v.title).length > 0;
  const longer = vSecs !== undefined && e.duration ? vSecs - e.duration : undefined;
  const lengthFits = longer === undefined ? undefined : longer >= -60 && longer <= Math.max(150, vSecs! * 0.15);
  if (sameTitle) {
    return lengthFits === false && Math.abs(longer!) > Math.max(600, vSecs! * 0.4) ? 0 : 10;
  }
  if (!lengthFits) {
    return 0;
  }

  let days: number | undefined;
  if (v.publishedAt && e.publishedAt) {
    const earliest = v.publishedAt - roughness(v.publishedText);
    days =
      e.publishedAt > v.publishedAt
        ? (e.publishedAt - v.publishedAt) / DAY
        : e.publishedAt < earliest
          ? (earliest - e.publishedAt) / DAY
          : 0;
    if (days > 10) {
      return 0;
    }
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

/** Pairs a channel's YouTube clips with its Nebula episodes, best pairs first, each episode used once. */
export function matchClips(clips: Clip[], episodes: NebulaEpisode[]): Map<string, NebulaEpisode> {
  const eps = episodes.map((e) => ({ e, words: words(e.title) }));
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
  const out = new Map<string, NebulaEpisode>();
  const used = new Set<string>();
  for (const { v, e } of pairs) {
    if (out.has(v.videoId) || used.has(e.slug)) {
      continue;
    }
    out.set(v.videoId, e);
    used.add(e.slug);
  }
  return out;
}
