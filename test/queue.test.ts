import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeQueue } from '../src/queue.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('jobs run one at a time, in the order they were asked for', async () => {
  const inTurn = makeQueue();
  const log: string[] = [];
  const job = (name: string, ms: number) => async () => {
    log.push(`${name} starts`);
    await wait(ms);
    log.push(`${name} ends`);
    return name;
  };
  assert.deepEqual(await Promise.all([inTurn(job('a', 10)), inTurn(job('b', 1))]), ['a', 'b']);
  assert.deepEqual(log, ['a starts', 'a ends', 'b starts', 'b ends']);
});

test('a failed job is reported to its caller, and the next one still runs', async () => {
  const inTurn = makeQueue();
  const bad = inTurn(() => Promise.reject(new Error('disk full')));
  const good = inTurn(() => Promise.resolve('saved'));
  await assert.rejects(bad, /disk full/);
  assert.equal(await good, 'saved');
});
