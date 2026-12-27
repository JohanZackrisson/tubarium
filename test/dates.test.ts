import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelToDate } from '../src/dates.ts';

const now = new Date(2026, 11, 13, 21, 0); // Sunday 13 Dec 2026, local time

test('relative labels', () => {
  assert.equal(labelToDate('Today', now), '2026-12-13');
  assert.equal(labelToDate('Yesterday', now), '2026-12-12');
  assert.equal(labelToDate('Idag', now), '2026-12-13');
  assert.equal(labelToDate('Monday', now), '2026-12-07');
  assert.equal(labelToDate('Saturday', now), '2026-12-12');
  assert.equal(labelToDate('Sunday', now), '2026-12-06');
  assert.equal(labelToDate('onsdag', now), '2026-12-09');
});

test('dates with and without a year', () => {
  assert.equal(labelToDate('3 Dec', now), '2026-12-03');
  assert.equal(labelToDate('Dec 3', now), '2026-12-03');
  assert.equal(labelToDate('20 Dec', now), '2025-12-20');
  assert.equal(labelToDate('Dec 3, 2024', now), '2024-12-03');
  assert.equal(labelToDate('3 dec. 2024', now), '2024-12-03');
  assert.equal(labelToDate('5 maj', now), '2026-05-05');
  assert.equal(labelToDate('Watch later', now), undefined);
});

test('relative published times', async () => {
  const { agoToTime } = await import('../src/dates.ts');
  const at = 1_000_000_000_000;
  assert.equal(agoToTime('3 hours ago', at), at - 3 * 3_600_000);
  assert.equal(agoToTime('Streamed 2 days ago', at), at - 2 * 86_400_000);
  assert.equal(agoToTime('för 1 vecka sedan', at), at - 7 * 86_400_000);
  assert.equal(agoToTime('1 year ago', at), at - 365 * 86_400_000);
  assert.equal(agoToTime('4 mo ago', at), at - 4 * 30 * 86_400_000);
  assert.equal(agoToTime('1 yr ago', at), at - 365 * 86_400_000);
  assert.equal(agoToTime('5 min ago', at), at - 5 * 60_000);
  assert.equal(agoToTime('2 hr ago', at), at - 2 * 3_600_000);
  assert.equal(agoToTime('för 3 månader sedan', at), at - 3 * 30 * 86_400_000);
  assert.equal(agoToTime('Premieres soon', at), undefined);
});
