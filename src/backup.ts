// Backup files: everything the extension has stored, as one JSON file.
// Pure functions, unit-tested in Node.
import { isoDate } from './dates.ts';

const APP = 'tubarium';
const FORMAT = 1;
/** Only means something to the copy of the extension that wrote it. */
const NOT_SAVED = ['devReopen'];

export type Stored = Record<string, unknown>;

export interface Backup {
  app: typeof APP;
  format: number;
  /** Extension version that wrote it. */
  version: string;
  /** ms */
  savedAt: number;
  data: Stored;
}

export function makeBackup(stored: Stored, version: string, now: number): Backup {
  const data = Object.fromEntries(Object.entries(stored).filter(([k]) => !NOT_SAVED.includes(k)));
  return { app: APP, format: FORMAT, version, savedAt: now, data };
}

export function backupFileName(now: number): string {
  return `tubarium-backup-${isoDate(new Date(now))}.json`;
}

type Check = (v: unknown) => boolean;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isSwitch: Check = (v) => typeof v === 'boolean';
const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.every(check);
const mapOf = (check: Check): Check => (v) => isObject(v) && Object.values(v).every(check);
const isClip: Check = (v) => isObject(v) && isText(v.videoId) && (v.title === undefined || isText(v.title));
const isRead =
  (check: (v: Record<string, unknown>) => boolean): Check =>
  (v) =>
    isObject(v) && isNumber(v.fetchedAt) && check(v);

/** What each stored value has to look like for the pages to be able to show it. */
const CHECKS: Record<string, Check> = {
  videos: mapOf(isClip),
  order: listOf(isText),
  settings: isObject,
  lastSyncAt: isNumber,
  channelRatings: mapOf((v) => isNumber(v) && Number.isInteger(v) && v >= 1 && v <= 5),
  tags: listOf(isText),
  channelTags: mapOf(listOf(isText)),
  collapsedTagGroups: listOf(isText),
  markedWatched: mapOf(isNumber),
  notInterested: mapOf(isNumber),
  channelSeenAt: mapOf(isNumber),
  channelSort: (v) => isText(v) && ['new', 'latest', 'rating', 'name'].includes(v),
  channelOnlyNew: isSwitch,
  discoverTab: isText,
  discoverSort: isText,
  discoverOnlyNewChannels: isSwitch,
  likes: isRead((v) => mapOf(isClip)(v.videos) && listOf(isText)(v.order)),
  subscriptions: isRead((v) => listOf((c) => isObject(c) && isText(c.channelId) && isText(c.name))(v.channels)),
  subsFeed: isRead((v) => listOf(isClip)(v.items)),
  discoverRelated: isRead((v) => listOf((s) => isObject(s) && isObject(s.seed) && listOf(isClip)(s.items))(v.sets)),
  nebula: isRead((v) => listOf((c) => isObject(c) && isText(c.slug) && isText(c.title))(v.channels)),
  nebulaMatches: (v) =>
    isObject(v) && mapOf(isText)(v.channels) && mapOf((c) => isObject(c) && isText(c.slug))(v.clips),
  nebulaOverrides: mapOf((v) => v === null || isText(v)),
  nebulaFollows: isRead((v) => listOf((c) => isObject(c) && isText(c.slug) && isText(c.title))(v.channels)),
  nebulaPairs: mapOf((v) => v === null || isText(v)),
  nebulaOnly: mapOf(listOf((c) => isObject(c) && isText(c.slug) && isText(c.title))),
  nebulaHistory: isRead((v) =>
    mapOf((p) => isObject(p) && isText(p.slug) && isText(p.title) && isNumber(p.at))(v.plays),
  ),
};
/**
 * Lists that are read again from YouTube or Nebula when missing.
 * A bad one is left out instead of refusing the file.
 */
const CACHES = ['subsFeed', 'discoverRelated', 'nebula', 'nebulaMatches', 'nebulaOnly', 'nebulaFollows'];
const isCache = (key: string) =>
  CACHES.includes(key) || key.startsWith('channel:') || key.startsWith('nebulaEpisodes:');
const isEpisode: Check = (v) => isObject(v) && isText(v.slug) && isText(v.title);

function checkFor(key: string): Check | undefined {
  if (key.startsWith('channel:')) {
    return isRead((v) => isText(v.channelId) && listOf(isClip)(v.items));
  }
  if (key.startsWith('nebulaEpisodes:')) {
    return isRead((v) => listOf(isEpisode)(v.items));
  }
  return Object.hasOwn(CHECKS, key) ? CHECKS[key] : undefined;
}

/** Reads a backup file. Throws an error that says what's wrong if it can't be restored. */
export function parseBackup(text: string): Backup {
  let b: unknown;
  try {
    b = JSON.parse(text);
  } catch {
    throw new Error('This file is damaged, cut short, or not a Tubarium backup.');
  }
  if (!isObject(b) || b.app !== APP || !isNumber(b.format) || !isNumber(b.savedAt) || !isObject(b.data)) {
    throw new Error('This isn’t a Tubarium backup.');
  }
  if (b.format > FORMAT) {
    throw new Error('This backup was made by a newer version of Tubarium. Update the extension first.');
  }
  const data: Stored = {};
  for (const [key, value] of Object.entries(b.data)) {
    const check = checkFor(key);
    // Something this version doesn't use.
    if (!check) {
      continue;
    }
    if (!check(value)) {
      if (isCache(key)) {
        continue;
      }
      throw new Error(`This backup is damaged: “${key}” isn’t readable.`);
    }
    data[key] = value;
  }
  if (!Object.keys(data).length) {
    throw new Error('This backup is empty.');
  }
  return { app: APP, format: b.format, version: String(b.version), savedAt: b.savedAt, data };
}

/** "1,204 clips in your history, 12 rated channels, 30 tagged channels", to compare a backup with what you have. */
export function describeData(d: Stored): string {
  const count = (key: string) => Object.keys((d[key] as object | undefined) ?? {}).length;
  const say = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  return [
    say(count('videos'), 'clip in your history', 'clips in your history'),
    say(count('channelRatings'), 'rated channel', 'rated channels'),
    say(count('channelTags'), 'tagged channel', 'tagged channels'),
  ].join(', ');
}
