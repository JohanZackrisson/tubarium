import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupFileName, describeData, makeBackup, parseBackup, type Stored } from '../src/backup.ts';

const clip = { videoId: 'a', title: 'Å “quoted” 🐟', isShort: false };
const stored = {
  videos: { a: { ...clip, firstSyncedAt: 1, lastSeenAt: 2 } },
  order: ['a'],
  settings: { hideShorts: true, preferNebula: false },
  lastSyncAt: 5,
  channelRatings: { UC1: 4 },
  tags: ['Topic/Science'],
  channelTags: { UC1: ['Topic/Science'] },
  collapsedTagGroups: [''],
  markedWatched: { b: 3 },
  notInterested: { c: 3 },
  channelSeenAt: { UC1: 3 },
  channelSort: 'rating',
  channelOnlyNew: true,
  discoverTab: 'hits',
  discoverSort: 'date',
  discoverOnlyNewChannels: false,
  likes: { fetchedAt: 1, videos: { a: { ...clip, likedSeenAt: 1 } }, order: ['a'] },
  subscriptions: { fetchedAt: 1, channels: [{ channelId: 'UC1', name: 'One' }] },
  subsFeed: { fetchedAt: 1, items: [{ ...clip, firstSeenAt: 1 }] },
  discoverRelated: { fetchedAt: 1, sets: [{ seed: { videoId: 'a', title: 'A' }, items: [clip] }] },
  nebula: { fetchedAt: 1, channels: [{ id: '1', slug: 'one', title: 'One', aliases: [] }] },
  nebulaMatches: { channels: { UC1: 'one' }, clips: { a: { slug: 'x', title: 'X' } } },
  nebulaOverrides: { UC2: null, UC3: 'three' },
  nebulaFollows: { fetchedAt: 1, channels: [{ id: '1', slug: 'one', title: 'One', aliases: [] }] },
  nebulaPairs: { x: 'a', y: null },
  nebulaOnly: { UC1: [{ slug: 'z', title: 'Z', publishedAt: 1 }] },
  nebulaHistory: { fetchedAt: 1, plays: { x: { slug: 'x', title: 'X', at: 1, percent: 50 } } },
  'channel:UC1': { v: 2, channelId: 'UC1', fetchedAt: 1, items: [clip] },
  'nebulaEpisodes:one': { fetchedAt: 1, items: [{ slug: 'x', title: 'X' }] },
};
const file = (data: Stored, over = {}) => JSON.stringify({ ...makeBackup(data, '1', 7), ...over });

test('a saved backup restores exactly what was stored', () => {
  const b = parseBackup(file({ ...stored, devReopen: true }));
  assert.deepEqual(b.data, stored);
  assert.equal(b.savedAt, 7);
});

test('files that are not a usable backup are refused', () => {
  assert.throws(() => parseBackup(''), /damaged/);
  assert.throws(() => parseBackup(file(stored).slice(0, -20)), /damaged/);
  for (const t of ['null', '[]', '{}', '{"app":"tubarium"}', file(stored, { app: 'other' })]) {
    assert.throws(() => parseBackup(t), /isn’t a Tubarium backup/);
  }
  assert.throws(() => parseBackup(file(stored, { format: 2 })), /newer version/);
  assert.throws(() => parseBackup(file({})), /empty/);
});

test('one unreadable value refuses the whole file and says which', () => {
  for (const [key, bad] of Object.entries({
    videos: { a: null }, order: 'a', channelRatings: { UC1: 9 }, channelTags: { UC1: 'x' }, likes: {},
  })) {
    assert.throws(() => parseBackup(file({ ...stored, [key]: bad })), new RegExp(`“${key}”`));
  }
});

test('an unreadable list that can be fetched again is left out', () => {
  const { 'channel:UC1': _, subsFeed: __, ...rest } = stored;
  assert.deepEqual(parseBackup(file({ ...stored, 'channel:UC1': { items: [] }, subsFeed: 1 })).data, rest);
});

test('values this version does not know are left out', () => {
  assert.deepEqual(parseBackup(file({ ...stored, toString: 1, somethingNew: {} })).data, stored);
});

test('the summary and file name', () => {
  assert.equal(describeData(stored), '1 clip in your history, 1 rated channel, 1 tagged channel');
  assert.equal(describeData({}), '0 clips in your history, 0 rated channels, 0 tagged channels');
  assert.equal(backupFileName(new Date(2026, 11, 7).getTime()), 'tubarium-backup-2026-12-07.json');
});
