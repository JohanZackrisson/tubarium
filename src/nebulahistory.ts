// Merges the watch history Nebula keeps for you into the extension's history.
// Pure functions, unit-tested in Node.
import type { StoredVideo } from './messages.ts';
import type { NebulaMatches } from './nebula.ts';
import { isoDate } from './dates.ts';
import { nebulaThumb } from './nebulafetch.ts';
import { placeNebulaPlays } from './storage.ts';

/** One clip in your Nebula history, stored under "nebulaHistory" by its slug. */
export interface NebulaPlay {
  slug: string;
  title: string;
  /** When Nebula last saved your progress (ms). */
  at: number;
  /** How far you got, 1–100. */
  percent: number;
  /** Seconds. */
  duration?: number;
  channelSlug?: string;
  channelName?: string;
  thumbnail?: string;
}

const PREFIX = 'nebula:';

/** Clips with no known YouTube version have this instead of a YouTube video id. */
export const nebulaOnlyId = (slug: string): string => PREFIX + slug;
/** The Nebula address of a clip that's only known on Nebula. */
export const nebulaOnlySlug = (videoId: string): string | undefined =>
  videoId.startsWith(PREFIX) ? videoId.slice(PREFIX.length) : undefined;

/** Channels you follow on Nebula but not on YouTube have this key instead of a YouTube channel id. */
export const nebulaChannelKey = nebulaOnlyId;
export const nebulaChannelSlug = nebulaOnlySlug;

/** 754 → "12:34" */
export function clock(seconds: number): string {
  const s = Math.round(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** How far you got in a clip, as Nebula sends it. */
export interface NebulaProgress {
  /** Seconds. */
  value?: number;
  completed?: boolean;
  updated_at?: string;
}

/** An entry of Nebula's Watch History, as far as it's used here. */
export interface NebulaHistoryItem {
  id?: string;
  slug?: string;
  title?: string;
  /** Seconds. */
  duration?: number;
  channel_slug?: string;
  channel_title?: string;
  images?: { thumbnail?: { src?: string } };
  engagement?: { progress?: NebulaProgress };
}

/** Reads one entry of Nebula's list. `progress` may come with it or be looked up separately. */
export function toPlay(e: NebulaHistoryItem | undefined, progress: NebulaProgress | undefined): NebulaPlay | undefined {
  const at = Date.parse(progress?.updated_at ?? '');
  if (!progress || !e?.slug || !e.title || !Number.isFinite(at)) {
    return undefined;
  }
  const value = Number(progress.value) || 0;
  if (!progress.completed && value <= 0) {
    return undefined;
  }
  const percent = progress.completed
    ? 100
    : e.duration
      ? Math.max(1, Math.min(100, Math.round((value / e.duration) * 100)))
      : 1;
  const src = e.images?.thumbnail?.src;
  return {
    slug: e.slug,
    title: e.title,
    at,
    percent,
    duration: e.duration || undefined,
    channelSlug: e.channel_slug || undefined,
    channelName: e.channel_title || undefined,
    thumbnail: nebulaThumb(src),
  };
}

/** Whether a play is later than the last one we know of. */
function isLater(v: StoredVideo, p: NebulaPlay): boolean {
  if (v.watchedAt && v.watchedDate === isoDate(new Date(v.watchedAt))) {
    // Nebula says when you stopped, the extension when you started: don't take one viewing for two.
    const sameViewing = v.watchedOn === 'nebula' && p.at - v.watchedAt < ((p.duration ?? 0) + 3600) * 1000;
    return p.at > v.watchedAt && !sameViewing;
  }
  return !v.watchedDate || isoDate(new Date(p.at)) > v.watchedDate;
}

/**
 * Adds your Nebula plays to the history. A clip that's also on YouTube becomes one
 * entry with the YouTube one; the furthest you got on either site counts. Running it
 * again changes nothing. Returns undefined when there's nothing to change.
 */
export function applyPlays(
  videos: Record<string, StoredVideo>, order: string[], plays: NebulaPlay[], matches: NebulaMatches, now: number,
): { videos: Record<string, StoredVideo>; order: string[] } | undefined {
  const idBySlug = new Map(Object.entries(matches.clips).map(([id, c]) => [c.slug, id]));
  const keyBySlug = new Map(Object.entries(matches.channels).map(([key, slug]) => [slug, key]));
  const out = { ...videos };
  const added: string[] = [];
  const removed = new Set<string>();
  let changed = false;
  for (const p of plays) {
    const own = nebulaOnlyId(p.slug);
    const id = idBySlug.get(p.slug) ?? own;
    if (id !== own && out[own]) {
      // Its YouTube version has turned up since: keep one entry.
      delete out[own];
      removed.add(own);
      changed = true;
    }
    const key = p.channelSlug ? keyBySlug.get(p.channelSlug) : undefined;
    const prev = out[id];
    const v: StoredVideo = prev ? { ...prev } : {
      videoId: id,
      title: p.title,
      channelName: key?.startsWith('name:') ? key.slice(5) : p.channelName,
      channelId: key?.startsWith('UC') ? key : undefined,
      duration: p.duration ? clock(p.duration) : undefined,
      thumbnail: id === own ? p.thumbnail : undefined,
      isShort: false,
      firstSyncedAt: now,
      lastSeenAt: now,
    };
    if (!prev) {
      added.push(id);
    }
    let touched = !prev;
    if (id === own && key?.startsWith('UC') && v.channelId !== key) {
      v.channelId = key;
      touched = true;
    }
    if (isLater(v, p)) {
      v.watchedAt = p.at;
      v.watchedDate = isoDate(new Date(p.at));
      v.watchedOn = 'nebula';
      touched = true;
    }
    // An entry without a figure counts as played in full, so don't lower it to a partial one.
    if (prev && prev.progressPercent === undefined ? p.percent >= 90 : p.percent > (v.progressPercent ?? 0)) {
      v.progressPercent = p.percent;
      v.progressAt = p.at;
      touched = true;
    }
    if (touched) {
      out[id] = v;
      changed = true;
    }
  }
  if (!changed) {
    return undefined;
  }
  const inOrder = new Set(order);
  const next = [...order.filter((id) => !removed.has(id)), ...added.filter((id) => !inOrder.has(id))];
  return { videos: out, order: placeNebulaPlays(next, out) };
}
