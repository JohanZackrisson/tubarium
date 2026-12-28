import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesQuery, summarizeChannels } from '../src/channels.ts';
import type { StoredVideo } from '../src/messages.ts';

const v = (videoId: string, title: string, channelName?: string, channelId?: string): StoredVideo =>
  ({ videoId, title, channelName, channelId, isShort: false, firstSyncedAt: 0, lastSeenAt: 0 });

test('summarizes channels, merging name-only entries with known ids', () => {
  const videos = {
    a: v('a', 'A', 'Chan', 'UC1'),
    b: v('b', 'B', 'Chan'),
    c: v('c', 'C', 'Other', 'UC2'),
    d: v('d', 'D'),
  };
  const list = summarizeChannels(videos, ['b', 'a', 'c', 'd']);
  assert.deepEqual(list.map((c) => [c.key, c.watched, c.lastVideo.videoId]), [['UC1', 2, 'b'], ['UC2', 1, 'c']]);
});

test('search matches every word in title or channel', () => {
  const x = v('x', 'Building a Rust compiler', 'Tsoding');
  assert.ok(matchesQuery(x, 'rust tsoding'));
  assert.ok(!matchesQuery(x, 'rust python'));
  assert.ok(matchesQuery(x, ''));
});
