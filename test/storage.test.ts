import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { StoredVideo } from '../src/messages.ts';
import type { NebulaHistoryRead } from '../src/nebularead.ts';
import { makeQueue } from '../src/queue.ts';
import { lastPlayedOnNebula, mergeBatch, recordProgress, recordWatch, replaceAll } from '../src/storage.ts';

// A stand-in for browser.storage.local.
let db: Record<string, unknown> = {};
const pick = (keys: string | string[] | null) =>
  Object.fromEntries(Object.entries(db).filter(([k]) => keys === null || [keys].flat().includes(k)));
const local = {
  get: async (keys: string | string[] | null) => structuredClone(pick(keys)),
  set: async (values: object) => void Object.assign(db, structuredClone(values)),
  remove: async (keys: string[]) => keys.forEach((k) => delete db[k]),
};
(globalThis as { browser?: unknown }).browser = { storage: { local } };
const { fetchNebulaHistory } = await import('../src/nebulasync.ts');

beforeEach(() => {
  db = {};
});

const clip = (videoId: string, watchedDate?: string, progressPercent?: number) =>
  ({ videoId, title: videoId, isShort: false, watchedDate, progressPercent });
const stored = (id: string) => (db.videos as Record<string, StoredVideo>)[id];
const noon = (day: number) => new Date(2026, 11, day, 12).getTime();

test('opening a finished clip again leaves it finished, also after a sync', async () => {
  await mergeBatch([clip('a', '2026-12-20', 100)], ['a']);
  await recordWatch({ videoId: 'a', at: noon(21), isShort: false });
  await recordProgress('a', 2);
  assert.equal(stored('a').progressPercent, 100);
  await mergeBatch([clip('a', '2026-12-21', 2)], ['a']);
  assert.equal(stored('a').progressPercent, 100);
});

test('getting further in a clip counts, here or as YouTube says', async () => {
  await mergeBatch([clip('a', '2026-12-20')], ['a']);
  assert.equal(stored('a').progressPercent, undefined);
  await recordProgress('a', 30);
  assert.equal(stored('a').progressPercent, 30);
  await mergeBatch([clip('a', '2026-12-20', 60)], ['a']);
  assert.equal(stored('a').progressPercent, 60);
  await mergeBatch([clip('a', '2026-12-20')], ['a']);
  assert.equal(stored('a').progressPercent, 60);
});

test('a sync keeps the last day you watched a clip', async () => {
  // The same clip under two days, newest first, on one page and on two.
  await mergeBatch([clip('a', '2026-12-20'), clip('b', '2026-12-19'), clip('a', '2026-12-10')], ['a', 'b']);
  await mergeBatch([clip('b', '2026-12-01')], ['a', 'b']);
  assert.equal(stored('a').watchedDate, '2026-12-20');
  assert.equal(stored('b').watchedDate, '2026-12-19');
  // A day header that can't be read.
  await mergeBatch([clip('a')], ['a']);
  assert.equal(stored('a').watchedDate, '2026-12-20');
  await mergeBatch([clip('a', '2026-12-22')], ['a']);
  assert.equal(stored('a').watchedDate, '2026-12-22');
});

test('a clip you play on YouTube later no longer counts as last watched on Nebula', async () => {
  await recordWatch({ videoId: 'a', at: noon(20), isShort: false, via: 'nebula' });
  assert.equal(lastPlayedOnNebula(stored('a')), true);
  await mergeBatch([clip('a', '2026-12-22')], ['a']);
  assert.equal(lastPlayedOnNebula(stored('a')), false);
});

const play = (slug: string) => ({ slug, title: slug, at: noon(20), percent: 100 });
const answer = (...slugs: string[]): NebulaHistoryRead => ({ signedIn: true, plays: slugs.map(play), skipped: 0 });
const nebulaSlugs = () => Object.keys((db.nebulaHistory as { plays: object }).plays);

test('new Nebula plays are added to the stored ones', async () => {
  db = { nebulaHistory: { fetchedAt: 1, plays: { old: play('old') } } };
  await fetchNebulaHistory(false, async () => answer('new'), makeQueue());
  assert.deepEqual(nebulaSlugs(), ['old', 'new']);
});

test('a backup restored while Nebula is being read stays as it was saved', async () => {
  db = { nebulaHistory: { fetchedAt: 2, plays: { old: play('old') } } };
  const inTurn = makeQueue();
  const backup = { nebulaHistory: { fetchedAt: 1, plays: { saved: play('saved') } } };
  await fetchNebulaHistory(false, async () => {
    void inTurn(() => replaceAll(backup));
    return answer('new');
  }, inTurn);
  assert.deepEqual(db, backup);
});
