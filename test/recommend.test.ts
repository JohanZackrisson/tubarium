import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channelTastes, missedHits, parseViews, pickSeeds, rankRelated, type Upload } from '../src/recommend.ts';
import type { StoredVideo } from '../src/messages.ts';

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

test('parses view counts in English and Swedish', () => {
  assert.equal(parseViews('1.3M views'), 1_300_000);
  assert.equal(parseViews('1,234 views'), 1234);
  assert.equal(parseViews('12K views'), 12_000);
  assert.equal(parseViews('1.3m'), 1_300_000);
  assert.equal(parseViews('1,3 mn visningar'), 1_300_000);
  assert.equal(parseViews('12 tn visningar'), 12_000);
  assert.equal(parseViews('1 234 567 visningar'), 1_234_567);
  assert.equal(parseViews('No views'), 0);
  assert.equal(parseViews(undefined), undefined);
});

const up = (videoId: string, views: number, ageDays: number, isShort = false): Upload =>
  ({ videoId, title: videoId, viewCountText: `${views} views`, publishedAt: NOW - ageDays * DAY, isShort });

test('missed hits: unwatched uploads well above the channel median', () => {
  const uploads = [
    up('a', 1000, 30),
    up('b', 1200, 40),
    up('c', 900, 50),
    up('d', 1100, 60),
    up('e', 1000, 70),
    up('hit', 8000, 45),
    up('short', 50000, 45, true),
  ];
  const hits = missedHits([{ key: 'UC1', uploads }], (u) => u.videoId === 'e', new Map(), NOW);
  assert.deepEqual(hits.map((h) => h.video.videoId), ['hit']);
  assert.ok(hits[0].ratio > 7);
});

test('missed hits: a two-day-old upload is compared with a smaller yardstick', () => {
  const uploads = [
    up('a', 1000, 30),
    up('b', 1000, 40),
    up('c', 1000, 50),
    up('d', 1000, 60),
    up('e', 1000, 70),
    up('fresh', 700, 2),
  ];
  const hits = missedHits([{ key: 'UC1', uploads }], () => false, new Map(), NOW);
  assert.deepEqual(hits.map((h) => h.video.videoId), ['fresh']);
});

test('missed hits: a channel you rated higher ranks first at equal ratios', () => {
  const ch = (key: string) => ({
    key,
    uploads: [
      up(`${key}a`, 1000, 30),
      up(`${key}b`, 1000, 40),
      up(`${key}c`, 1000, 50),
      up(`${key}d`, 1000, 60),
      up(`${key}e`, 1000, 70),
      up(`${key}hit`, 5000, 45),
    ],
  });
  const tastes = channelTastes({}, { UC1: 2, UC2: 5 }, () => undefined);
  const hits = missedHits([ch('UC1'), ch('UC2')], () => false, tastes, NOW);
  assert.deepEqual(hits.map((h) => h.video.videoId), ['UC2hit', 'UC1hit']);
});

const sv = (videoId: string, channelId: string, progressPercent?: number): StoredVideo =>
  ({ videoId, title: `T${videoId}`, channelId, progressPercent, isShort: false, firstSyncedAt: 0, lastSeenAt: 0 });

test('seeds: finished videos only, at most two per channel, none from channels you rated 1–2', () => {
  const videos = {
    a: sv('a', 'UC1', 95),
    b: sv('b', 'UC1', 100),
    c: sv('c', 'UC1', 92),
    d: sv('d', 'UC2', 50),
    e: sv('e', 'UC3', 99),
    f: sv('f', 'UC4', 99),
  };
  const tastes = channelTastes(videos, { UC4: 1 }, (v) => v.channelId);
  const seeds = pickSeeds(videos, ['a', 'b', 'c', 'd', 'e', 'f'], tastes, (v) => v.channelId);
  assert.deepEqual(seeds.map((v) => v.videoId).sort(), ['a', 'b', 'e']);
});

test('related: suggested next to more finished videos ranks first; seen ones are dropped', () => {
  const item = (videoId: string, channelId = 'UCx') => ({ videoId, title: videoId, channelId, isShort: false });
  const sets = [
    { seed: { videoId: 's1', title: 'One' }, items: [item('x'), item('y'), item('seen')] },
    { seed: { videoId: 's2', title: 'Two' }, items: [item('x'), item('z', 'UCnew')] },
  ];
  const picks = rankRelated(sets, (v) => v.videoId === 'seen', new Map(), new Set(['UCx']));
  assert.equal(picks[0].video.videoId, 'x');
  assert.deepEqual(picks[0].because, ['One', 'Two']);
  assert.ok(!picks.some((p) => p.video.videoId === 'seen'));
  assert.equal(picks.find((p) => p.video.videoId === 'z')!.newChannel, true);
});

test('seeds: liked videos count, even unfinished or not in your history, and rank first', () => {
  const videos = { a: sv('a', 'UC1', 95), b: sv('b', 'UC2', 30) };
  const liked = [
    { videoId: 'b', title: 'Tb', channelId: 'UC2', isShort: false },
    { videoId: 'x', title: 'Tx', channelId: 'UC3', isShort: false },
  ];
  const tastes = channelTastes(videos, {}, (v) => v.channelId, liked);
  assert.equal(tastes.get('UC3')!.liked, 1);
  const seeds = pickSeeds(videos, ['a', 'b'], tastes, (v) => v.channelId, 15, liked);
  assert.deepEqual(seeds.map((v) => v.videoId), ['b', 'x', 'a']);
});

test('parses a playlist row (Liked videos)', async () => {
  const { parseHistory } = await import('../src/parse.ts');
  const data = {
    contents: [
      {
        playlistVideoRenderer: {
          videoId: 'v1',
          title: { runs: [{ text: 'Hi' }] },
          shortBylineText: { runs: [{ text: 'Chan', navigationEndpoint: { browseEndpoint: { browseId: 'UCabc' } } }] },
          lengthText: { simpleText: '3:00' },
        },
      },
    ],
  };
  const page = parseHistory(data);
  assert.deepEqual(
    page.items.map((i) => [i.videoId, i.title, i.channelName, i.channelId]),
    [['v1', 'Hi', 'Chan', 'UCabc']],
  );
});
