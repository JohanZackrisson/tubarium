import type { ChannelItem, HistoryItem } from './parse.ts';

export interface StoredVideo extends HistoryItem {
  firstSyncedAt: number;
  lastSeenAt: number;
  /** Day you last watched it (YYYY-MM-DD, local), from the history page's day headers. */
  watchedDate?: string;
  /** Exact time (ms) you last started it, recorded by the extension while you watched in this Firefox. */
  watchedAt?: number;
  /** When the extension last measured progressPercent while you watched (ms). */
  progressAt?: number;
  /** Every recorded start time, newest first (capped). */
  watchTimes?: number[];
  /** Set when the play at watchedAt was on Nebula, so YouTube's own history doesn't list it. */
  watchedOn?: 'nebula';
}

export interface WatchEvent {
  videoId: string;
  at: number;
  isShort: boolean;
  title?: string;
  channelName?: string;
  channelId?: string;
  duration?: string;
  via?: 'nebula';
}

export interface SyncProgress {
  state: 'running' | 'done' | 'error';
  pages: number;
  found: number;
  added: number;
  message?: string;
}

export interface ChannelPage {
  channelName?: string;
  items: HistoryItem[];
  continuation?: string;
}

/** Cached uploads of one channel, newest first. */
export interface ChannelUploads {
  /** Format version; older caches are reloaded. */
  v?: number;
  channelId: string;
  channelName?: string;
  fetchedAt: number;
  items: HistoryItem[];
  continuation?: string;
}

export interface Subscriptions {
  fetchedAt: number;
  channels: ChannelItem[];
}

export interface FeedItem extends HistoryItem {
  /** When this extension first saw the upload in your subscriptions feed. */
  firstSeenAt: number;
  /** Estimated from "2 hours ago" when first seen. */
  publishedAt?: number;
}

/** Recent uploads from your subscriptions feed, newest first. */
export interface SubsFeed {
  fetchedAt: number;
  items: FeedItem[];
}

/** Something being loaded right now. */
export interface BusyTask {
  id: string;
  label: string;
}

export type Message =
  | { type: 'busy'; tasks: BusyTask[] }
  | { type: 'getBusy' }
  | { type: 'restore'; data: Record<string, unknown> }
  | { type: 'saveSubs'; channels: ChannelItem[] }
  | { type: 'saveFeed'; items: HistoryItem[] }
  | { type: 'fetchChannel'; channelId: string; continuation?: string; pages: number }
  | { type: 'channelPages'; channelId: string; continuation?: string; pages: number }
  | { type: 'startSync'; full: boolean }
  | { type: 'runSync'; full: boolean; knownIds: string[]; knownLikes?: string[] }
  | { type: 'saveBatch'; items: (HistoryItem & { watchedDate?: string })[]; first: boolean }
  | { type: 'watched'; event: WatchEvent }
  | { type: 'watchProgress'; videoId: string; percent: number }
  | { type: 'progress'; progress: SyncProgress }
  | { type: 'scanChannels'; channelIds: string[]; pages: number }
  | { type: 'findRelated'; seeds: RelatedSeed[] }
  | { type: 'relatedVideos'; videoId: string }
  | { type: 'discoverProgress'; text: string; done: boolean }
  /** With `channel`, a channel key, only that channel's list is brought up to date. */
  | { type: 'syncNebula'; full?: boolean; channel?: string }
  | { type: 'readNebulaHistory'; known: Record<string, number>; full: boolean }
  | { type: 'nebulaStatus'; text: string }
  | { type: 'nebulaWatched'; slug: string; at: number; duration: number }
  | { type: 'nebulaProgress'; slug: string; percent: number; duration: number }
  | { type: 'saveLikes'; items: HistoryItem[]; complete: boolean };

/** Your Liked videos on YouTube, stored under "likes". */
export interface Likes {
  fetchedAt: number;
  /** videoId -> the video as the Liked videos list shows it, plus when this extension first saw the like. */
  videos: Record<string, HistoryItem & { likedSeenAt: number }>;
  /** Newest like first. */
  order: string[];
}

/** A video you finished, used to ask YouTube what's like it. */
export interface RelatedSeed {
  videoId: string;
  title: string;
  channelKey?: string;
  liked?: boolean;
}

/** YouTube's suggestions next to each seed, stored under "discoverRelated". */
export interface StoredRelated {
  fetchedAt: number;
  sets: { seed: RelatedSeed; items: HistoryItem[] }[];
}
