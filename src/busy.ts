// What the extension is loading right now, so every page can show that it's working.
// The background script owns the list; pages mirror it.
import type { BusyTask } from './messages.ts';
import { tell } from './tell.ts';

const HEARTBEAT_MS = 4000;
/**
 * Firefox can stop the background script at any time.
 * A page that hears nothing for this long assumes the work stopped too.
 */
export const BUSY_STALE_MS = 15_000;

const tasks = new Map<string, string>();
let heartbeat: ReturnType<typeof setInterval> | undefined;

export function busyTasks(): BusyTask[] {
  return [...tasks].map(([id, label]) => ({ id, label }));
}

function broadcast(): void {
  void tell({ type: 'busy', tasks: busyTasks() });
}

/** Starts a task, or changes what it says it's doing. */
export function setBusy(id: string, label: string): void {
  if (tasks.get(id) === label) {
    return;
  }
  tasks.set(id, label);
  heartbeat ??= setInterval(broadcast, HEARTBEAT_MS);
  broadcast();
}

export function clearBusy(id: string): void {
  if (!tasks.delete(id)) {
    return;
  }
  if (!tasks.size) {
    clearInterval(heartbeat);
    heartbeat = undefined;
  }
  broadcast();
}
