import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message } from '../src/messages.ts';

const sent: Message[] = [];
Object.assign(globalThis, {
  browser: { runtime: { sendMessage: (m: Message) => Promise.resolve(void sent.push(m)) } },
});
const { busyTasks, clearBusy, setBusy } = await import('../src/busy.ts');

test('pages hear about each task starting, changing and ending', () => {
  setBusy('sync', 'Syncing…');
  setBusy('channel:a', 'Loading uploads…');
  setBusy('sync', 'Syncing… 200 videos');
  assert.deepEqual(busyTasks().map((t) => t.label), ['Syncing… 200 videos', 'Loading uploads…']);
  clearBusy('sync');
  assert.deepEqual(sent.at(-1), { type: 'busy', tasks: [{ id: 'channel:a', label: 'Loading uploads…' }] });
  clearBusy('channel:a');
  assert.deepEqual(sent.at(-1), { type: 'busy', tasks: [] });
  assert.equal(sent.length, 5);
});

test('repeats and unknown tasks send nothing', () => {
  sent.length = 0;
  setBusy('x', 'X');
  setBusy('x', 'X');
  clearBusy('y');
  assert.equal(sent.length, 1);
  clearBusy('x');
});

test('a running task is repeated so pages know it is still alive', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  sent.length = 0;
  setBusy('x', 'X');
  t.mock.timers.tick(8000);
  assert.equal(sent.length, 3);
  clearBusy('x');
  t.mock.timers.tick(8000);
  assert.equal(sent.length, 4);
});
