import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  API,
  nebulaReader,
  patiently,
  planCatchUp,
  readChannel,
  readNewClips,
  withFirstSeen,
  withNewClips,
  type NebulaItem,
} from '../src/nebulafetch.ts';
import { readFollows } from '../src/nebularead.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-28T12:00:00Z');
const ago = (days: number) => NOW - days * DAY;
const clip = (slug: string, days: number, channels = ['a']) => ({
  slug,
  title: `Title ${slug}`,
  duration: 600,
  published_at: new Date(ago(days)).toISOString(),
  channel_slug: channels[0],
  channel_slugs: channels,
});
const answer = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
/** Serves the pages in turn and records the addresses asked for. */
const pages = (...list: NebulaItem[][]) => {
  const asked: string[] = [];
  const get = async (url: string) => {
    asked.push(url);
    const results = list[asked.length - 1];
    if (!results) {
      throw new Error('offline');
    }
    return { results, next: asked.length < list.length ? `${API}/next${asked.length}` : null };
  };
  return { get, asked };
};

test('waits as long as Nebula asks, then sends the request again', async () => {
  const waits: number[] = [];
  const answers = [
    answer({ detail: 'throttled' }, 429, { 'Retry-After': '16' }),
    answer({ detail: 'Request was throttled. Expected available in 7 seconds.' }, 429),
    answer({ ok: true }),
  ];
  const res = await patiently(
    async () => answers.shift()!,
    () => {},
    async (ms) => void waits.push(ms),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(waits, [17_000, 8_000]);
});

test('gives up when the refusals go on, or the wait is very long', async () => {
  let sent = 0;
  const always = (after: string) => async () => (sent++, answer({}, 429, { 'Retry-After': after }));
  assert.equal((await patiently(always('5'), () => {}, async () => {})).status, 429);
  assert.equal(sent, 4);
  sent = 0;
  assert.equal((await patiently(always('3600'), () => {}, async () => {})).status, 429);
  assert.equal(sent, 1);
});

test('a long run stays under 30 requests a minute', async () => {
  let now = NOW;
  const at: number[] = [];
  const get = nebulaReader(() => {}, {
    fetch: async () => (at.push(now), answer({ results: [], next: null })),
    wait: async (ms) => void (now += ms),
    now: () => now,
  });
  for (let i = 0; i < 100; i++) {
    await get(`${API}/x`);
  }
  for (const t of at) {
    assert.ok(at.filter((u) => u >= t && u < t + 60_000).length <= 30);
  }
  await assert.rejects(get('https://example.com/'), /Unexpected address/);
});

test('one list catches up every channel read recently', () => {
  const recent = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}`, ago(1 + i / 100)]));
  const plan = planCatchUp(recent, NOW);
  assert.deepEqual(plan.alone, []);
  assert.equal(plan.since, ago(1.39) - 3 * DAY);
  // One channel from long ago is asked for alone, so the list needn't go back that far.
  const mixed = planCatchUp({ ...recent, ancient: ago(300) }, NOW);
  assert.deepEqual(mixed.alone, ['ancient']);
  assert.equal(mixed.since, plan.since);
  assert.deepEqual(planCatchUp({}, NOW), { since: undefined, alone: [] });
});

test('new clips are sorted by channel, across pages', async () => {
  const { get, asked } = pages([clip('n1', 0.1), clip('n2', 0.2, ['b', 'c'])], [clip('n3', 1)]);
  const fresh = await readNewClips(get, ago(4));
  assert.deepEqual(
    [...fresh].map(([ch, es]) => [ch, es.map((e) => e.slug)]),
    [
      ['a', ['n1', 'n3']],
      ['b', ['n2']],
      ['c', ['n2']],
    ],
  );
  assert.equal(new URL(asked[0]).searchParams.get('published_at_after'), new Date(ago(4)).toISOString());
});

test('stops at the right date even if Nebula ignores the filter, and fails rather than leaving a gap', async () => {
  const ignored = pages([clip('n1', 1), clip('old', 9)], [clip('older', 10)]);
  await readNewClips(ignored.get, ago(4));
  assert.equal(ignored.asked.length, 1);
  const half = async (url: string) => {
    if (url.includes('next')) {
      throw new Error('offline');
    }
    return { results: [clip('n1', 1)], next: `${API}/next` };
  };
  await assert.rejects(readNewClips(half, ago(4)), /offline/);
});

test('new clips go into the stored list, and replace renamed ones', () => {
  const old = {
    fetchedAt: ago(1),
    items: [
      { slug: 'x', title: 'Old name', publishedAt: ago(2) },
      { slug: 'y', title: 'Y', publishedAt: ago(5) },
    ],
  };
  const next = withNewClips(
    old,
    [
      { slug: 'z', title: 'Z', publishedAt: ago(0.5) },
      { slug: 'x', title: 'New name', publishedAt: ago(2) },
    ],
    NOW,
  );
  assert.deepEqual(
    next.items.map((e) => e.title),
    ['Z', 'New name', 'Y'],
  );
  assert.equal(next.fetchedAt, NOW);
  assert.equal(withNewClips(old, undefined, NOW).items, old.items);
});

test('one channel: reads everything the first time, later only up to what it knows', async () => {
  const channel = { id: 'video_channel:1', slug: 'a', title: 'A' };
  const first = pages([clip('n1', 1)], [clip('n2', 200)]);
  const all = await readChannel(first.get, channel);
  assert.deepEqual(all.items.map((e) => e.slug), ['n1', 'n2']);
  const later = pages([clip('n0', 0), clip('n1', 1)], [clip('n2', 200)]);
  assert.deepEqual((await readChannel(later.get, channel, all.items)).items.map((e) => e.slug), ['n0', 'n1', 'n2']);
  assert.equal(later.asked.length, 1);
});

test('reads the preview image, and whether Nebula calls a clip its own', async () => {
  const src = 'https://images.nebula.tv/abc?width=9';
  const get = pages([
    { ...clip('p', 1), images: { thumbnail: { src } }, attributes: ['free_sample_eligible', 'is_nebula_plus'] },
    { ...clip('f', 2), attributes: ['is_nebula_first'] },
  ]).get;
  const { items } = await readChannel(get, { id: 'video_channel:1', slug: 'a', title: 'A' });
  assert.equal(items[0].thumbnail, 'https://images.nebula.tv/abc?format=jpeg&width=400');
  assert.equal(items[0].exclusive, true);
  assert.equal(items[1].exclusive, undefined);
});

test('remembers when a clip turned up, but not for the first list of a channel', () => {
  const list = (fetchedAt: number, ...slugs: string[]) => ({
    fetchedAt,
    items: slugs.map((slug) => ({ slug, title: slug })),
  });
  const first = withFirstSeen(list(1, 'a'), undefined);
  assert.deepEqual(first.items, [{ slug: 'a', title: 'a' }]);
  const second = withFirstSeen(list(2, 'b', 'a'), first);
  const third = withFirstSeen(list(3, 'c', 'b', 'a'), second);
  assert.deepEqual(third.items.map((e) => e.firstSeenAt), [3, 2, undefined]);
});

test('reads all the channels you follow, or throws', async () => {
  const channel = (slug: string) => ({ id: `video_channel:${slug}`, slug, title: slug.toUpperCase() });
  const two = pages([channel('a')], [channel('b'), {}]);
  assert.deepEqual((await readFollows(two.get)).map((c) => c.slug), ['a', 'b']);
  assert.match(two.asked[0], /video_channels\/\?following=true/);
  await assert.rejects(readFollows(async () => ({ following: ['Can not filter by user engagement'] })));
});
