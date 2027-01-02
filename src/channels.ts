import type { StoredVideo } from './messages.ts';
import type { ChannelItem } from './parse.ts';

export interface ChannelSummary {
  key: string; // channel id, or "name:<name>" when YouTube gave no id
  name: string;
  channelId?: string;
  watched: number;
  lastVideo: StoredVideo;
}

export function channelKey(v: Pick<StoredVideo, 'channelId' | 'channelName'>): string | undefined {
  if (v.channelId) {
    return v.channelId;
  }
  if (v.channelName) {
    return `name:${v.channelName}`;
  }
  return undefined;
}

/**
 * Tells whether you subscribe to a clip's channel. Clips don't always carry the channel id, so those are
 * looked up by name. The answer is undefined for a clip without a channel, and until
 * subscriptions are synced.
 */
export function subscriptionCheck(
  subs: Pick<ChannelItem, 'channelId' | 'name'>[],
): (v: Pick<StoredVideo, 'channelId' | 'channelName'>) => boolean | undefined {
  const ids = new Set(subs.map((c) => c.channelId));
  const names = new Set(subs.map((c) => c.name));
  return (v) => {
    if (!subs.length || !(v.channelId || v.channelName)) {
      return undefined;
    }
    return v.channelId ? ids.has(v.channelId) : !!v.channelName && names.has(v.channelName);
  };
}

/** Channels from the history, most-watched first. `order` is most recent first. */
export function summarizeChannels(videos: Record<string, StoredVideo>, order: string[]): ChannelSummary[] {
  const byKey = new Map<string, ChannelSummary>();
  // Fill name-only entries' ids when another video from the same channel name has one.
  const idByName = new Map<string, string>();
  for (const id of order) {
    const v = videos[id];
    if (v?.channelId && v.channelName) {
      idByName.set(v.channelName, v.channelId);
    }
  }
  for (const id of order) {
    const v = videos[id];
    if (!v) {
      continue;
    }
    const channelId = v.channelId ?? (v.channelName ? idByName.get(v.channelName) : undefined);
    const key = channelKey({ channelId, channelName: v.channelName });
    if (!key) {
      continue;
    }
    const c = byKey.get(key);
    if (c) {
      c.watched++;
    } else {
      byKey.set(key, { key, name: v.channelName ?? channelId ?? key, channelId, watched: 1, lastVideo: v });
    }
  }
  return [...byKey.values()].sort((a, b) => b.watched - a.watched || a.name.localeCompare(b.name));
}

export function matchesQuery(v: StoredVideo, query: string): boolean {
  if (!query) {
    return true;
  }
  const hay = `${v.title} ${v.channelName ?? ''}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => hay.includes(word));
}
