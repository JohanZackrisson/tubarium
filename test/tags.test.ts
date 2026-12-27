import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTag, deleteTag, tagChannel, tagCounts, untagChannel, type TagState } from '../src/tags.ts';

const empty: TagState = { tags: [], channelTags: {} };

test('tags: create, assign several, remove, delete', () => {
  let s = createTag(empty, ' Science ');
  s = createTag(s, 'science'); // duplicate, ignored
  assert.deepEqual(s.tags, ['Science']);
  s = tagChannel(s, 'UC1', 'science'); // matches existing case-insensitively
  s = tagChannel(s, 'UC1', 'Music'); // new tag is created on the fly
  s = tagChannel(s, 'UC1', 'Music'); // no duplicates
  s = tagChannel(s, 'UC2', 'Music');
  assert.deepEqual(s.tags, ['Music', 'Science']);
  assert.deepEqual(s.channelTags, { UC1: ['Music', 'Science'], UC2: ['Music'] });
  assert.deepEqual([...tagCounts(s)], [['Music', 2], ['Science', 1]]);
  s = untagChannel(s, 'UC2', 'Music');
  assert.deepEqual(s.channelTags, { UC1: ['Music', 'Science'] });
  s = deleteTag(s, 'Science');
  assert.deepEqual(s, { tags: ['Music'], channelTags: { UC1: ['Music'] } });
  s = untagChannel(s, 'UC1', 'Music'); // last use gone, so the tag goes too
  assert.deepEqual(s, { tags: [], channelTags: {} });
});

test('groups tags by the part before "/"', async () => {
  const { groupTags, tagLabel } = await import('../src/tags.ts');
  const groups = groupTags(['Topic/Science', 'Fun', 'mood/Calm', 'Topic/Art', 'Background']);
  assert.deepEqual(groups.map((g) => [g.name, g.tags.map((t) => t.label)]), [
    [undefined, ['Background', 'Fun']],
    ['mood', ['Calm']],
    ['Topic', ['Art', 'Science']],
  ]);
  assert.equal(tagLabel('Topic/Science'), 'Science');
  assert.equal(tagLabel('Fun'), 'Fun');
});

test('suggests tags while typing', async () => {
  const { suggestTags } = await import('../src/tags.ts');
  const all = ['Topic/Science', 'Topic/Art', 'Sci-fi', 'Music', 'Classical music'];
  assert.deepEqual(suggestTags(all, 'sci'), ['Sci-fi', 'Topic/Science']);
  assert.deepEqual(suggestTags(all, 'mus'), ['Music', 'Classical music']);
  assert.deepEqual(suggestTags(all, 'topic'), ['Topic/Art', 'Topic/Science']);
  assert.deepEqual(suggestTags(all, 'mus', ['Music']), ['Classical music']);
});
