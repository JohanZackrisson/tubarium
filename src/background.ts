import type { ChannelPage, ChannelUploads, Message, RelatedSeed, StoredRelated, SyncProgress } from './messages.ts';
import type { NebulaHistoryRead } from './nebularead.ts';
import type { HistoryItem } from './parse.ts';
import { busyTasks, clearBusy, setBusy } from './busy.ts';
import { setupDevReload } from './devreload.ts';
import { makeQueue } from './queue.ts';
import { loadSettings, setUpNewInstall } from './settings.ts';
import { tell } from './tell.ts';
import {
  applyNebulaHistory,
  fetchNebulaHistory,
  mayUseNebula,
  nebulaPlay,
  nebulaProgressVideo,
  rematchSoon,
  syncNebula,
} from './nebulasync.ts';
import {
  lastPlayedOnNebula,
  loadAll,
  mergeBatch,
  recordProgress,
  recordWatch,
  replaceAll,
  saveFeed,
  saveLikes,
  saveSubscriptions,
} from './storage.ts';

const APP_URL = browser.runtime.getURL('app.html');
void setupDevReload();
browser.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    void writeInTurn(setUpNewInstall);
  }
});

async function openApp(): Promise<void> {
  const [existing] = await browser.tabs.query({ url: APP_URL });
  if (existing?.id !== undefined) {
    await browser.tabs.update(existing.id, { active: true });
  } else {
    await browser.tabs.create({ url: APP_URL });
  }
}
browser.action.onClicked.addListener(() => void openApp());

// Sync state for the current run.
let syncOrder: string[] = [];
let tabWeOpened: number | undefined;
let running = false;
let syncIsFull = false;

const logError = (e: unknown) => console.log('[Tubarium]', e);

/** Every change to the stored history goes through here, so no two of them overwrite each other. */
const inTurn = makeQueue();

/** The same, for a change nobody waits for. */
async function writeInTurn(write: () => Promise<unknown>): Promise<void> {
  try {
    await inTurn(write);
  } catch (e) {
    logError(e);
  }
}

// New uploads, suggestions or likes may have a Nebula version: look again.
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') {
    return;
  }
  if (
    Object.keys(changes).some(
      (k) =>
        ['subscriptions', 'subsFeed', 'discoverRelated', 'likes', 'nebulaOverrides', 'nebulaPairs'].includes(k) ||
        k.startsWith('channel:'),
    )
  ) {
    rematchSoon();
  }
  // A clip that was only known on Nebula may now have a YouTube version, or the other way round.
  if (changes.nebulaMatches) {
    void writeInTurn(applyNebulaHistory);
  }
});

browser.runtime.onMessage.addListener((raw: unknown, sender) => {
  const msg = raw as Message;
  if (msg.type === 'getBusy') {
    return Promise.resolve(busyTasks());
  }
  if (msg.type === 'startSync') {
    void startSync(msg.full);
    return;
  }
  if (msg.type === 'saveBatch') {
    if (msg.first) {
      syncOrder = [];
    }
    for (const it of msg.items) {
      if (!syncOrder.includes(it.videoId)) {
        syncOrder.push(it.videoId);
      }
    }
    const order = [...syncOrder];
    return inTurn(() => mergeBatch(msg.items, order)); // resolves to the number of new videos
  }
  if (msg.type === 'restore') {
    // In turn with the other writes, so none of them puts back what it read before the restore.
    return inTurn(() => replaceAll(msg.data)); // resolves to what was stored before
  }
  if (msg.type === 'saveSubs') {
    return inTurn(() => saveSubscriptions(msg.channels));
  }
  if (msg.type === 'saveFeed') {
    return inTurn(() => saveFeed(msg.items));
  }
  if (msg.type === 'saveLikes') {
    return inTurn(() => saveLikes(msg.items, msg.complete));
  }
  if (msg.type === 'fetchChannel') {
    return fetchChannel(msg.channelId, msg.continuation, msg.pages);
  }
  if (msg.type === 'scanChannels') {
    return scanChannels(msg.channelIds, msg.pages);
  }
  if (msg.type === 'findRelated') {
    return findRelated(msg.seeds);
  }
  if (msg.type === 'watchProgress') {
    void writeInTurn(() => recordProgress(msg.videoId, msg.percent));
    return;
  }
  if (msg.type === 'watched') {
    void writeInTurn(() => recordWatch(msg.event));
    return;
  }
  if (msg.type === 'syncNebula') {
    return syncNebula(!!msg.full, msg.channel);
  }
  if (msg.type === 'nebulaWatched') {
    void writeInTurn(async () => {
      if (!(await loadSettings()).useNebula) {
        return;
      }
      const event = await nebulaPlay(msg.slug, msg.at, msg.duration);
      if (event) {
        await recordWatch(event);
      }
    });
    return;
  }
  if (msg.type === 'nebulaProgress') {
    void writeInTurn(async () => {
      if (!(await loadSettings()).useNebula) {
        return;
      }
      const videoId = await nebulaProgressVideo(msg.slug, msg.duration);
      if (videoId) {
        await recordProgress(videoId, msg.percent);
      }
    });
    return;
  }
  if (msg.type === 'progress') {
    if (msg.progress.state === 'done') {
      void browser.storage.local.set({ lastSyncAt: Date.now() });
      void importNebula(syncIsFull);
    }
    if (msg.progress.state !== 'running') {
      finishSync();
    } else {
      setBusy('sync', msg.progress.message ?? `Reading your YouTube history… ${msg.progress.found} videos so far`);
    }
    return;
  }
  void sender;
});

async function startSync(full: boolean): Promise<void> {
  if (running) {
    return;
  }
  running = true;
  setBusy('sync', 'Opening YouTube to sync…');
  syncIsFull = full;
  try {
    const { order } = await loadAll();
    const tabId = await openTab('https://www.youtube.com/feed/history');
    tabWeOpened = tabId;
    const likes = (await browser.storage.local.get('likes')).likes as { order?: string[] } | undefined;
    await sendWhenReady(tabId, { type: 'runSync', full, knownIds: order, knownLikes: likes?.order ?? [] });
  } catch (e) {
    broadcast({ state: 'error', pages: 0, found: 0, added: 0, message: String(e) });
    finishSync();
  }
}

let importing = false;

function nebulaStatus(text: string): void {
  void tell({ type: 'nebulaStatus', text });
}

/** After a YouTube sync: reads your Nebula history in a background tab, refreshes the matches, and merges the two. */
async function importNebula(full: boolean): Promise<void> {
  if (importing || !(await mayUseNebula())) {
    return;
  }
  importing = true;
  let tabId: number | undefined;
  let text = '';
  let noFollows = false;
  try {
    nebulaStatus('Reading your Nebula history…');
    setBusy('nebulaHistory', 'Reading your Nebula history…');
    tabId = await openTab('https://nebula.tv/library/watch-history');
    const id = tabId;
    const got = await fetchNebulaHistory(
      full,
      async (known, all) =>
        (await sendWhenReady(id, { type: 'readNebulaHistory', known, full: all })) as NebulaHistoryRead,
      inTurn,
    );
    if (!got.signedIn) {
      text = 'Nebula history not read: you’re not signed in to nebula.tv in this Firefox.';
    } else if (!got.plays.length && got.skipped) {
      text = 'Nebula history not read: its entries had an unexpected format.';
    }
    noFollows = got.signedIn && !got.follows;
  } catch (e) {
    logError(e);
    text = `Reading your Nebula history failed: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (tabId !== undefined) {
      void closeTab(tabId);
    }
  }
  try {
    let failed: number | undefined;
    try {
      failed = await syncNebula(full);
    } catch (e) {
      logError(e);
    }
    await writeInTurn(applyNebulaHistory);
    if (!text) {
      const { videos } = await loadAll();
      text = `${Object.values(videos).filter(lastPlayedOnNebula).length} clips ` +
        `in your history were last watched on Nebula.`;
    }
    if (noFollows) {
      text += ' The channels you follow on Nebula couldn’t be read; the next sync tries again.';
    }
    if (failed === undefined) {
      text += ' Reading Nebula’s channel list failed; the next sync tries again.';
    } else if (failed) {
      text += ` The new clips of ${failed} Nebula ${failed === 1 ? 'channel' : 'channels'} ` +
        `couldn’t be read; the next sync tries again.`;
    }
  } finally {
    importing = false;
    clearBusy('nebulaHistory');
    nebulaStatus(text);
  }
}

// Closing the background tab ends the sync, so say so instead of looking busy forever.
browser.tabs.onRemoved.addListener((tabId) => {
  if (!running || tabId !== tabWeOpened) {
    return;
  }
  tabWeOpened = undefined;
  broadcast({ state: 'error', pages: 0, found: 0, added: 0, message: 'the background YouTube tab was closed' });
  finishSync();
});

function finishSync(): void {
  running = false;
  clearBusy('sync');
  if (tabWeOpened !== undefined) {
    void closeTab(tabWeOpened);
    tabWeOpened = undefined;
  }
}

function broadcast(progress: SyncProgress): void {
  void tell({ type: 'progress', progress });
}

/**
 * Loads a channel's uploads in a background YouTube tab, appends them to the
 * cached list in storage under "channel:<id>", and returns the updated cache.
 */
async function fetchChannel(
  channelId: string,
  continuation: string | undefined,
  pages: number,
): Promise<ChannelUploads> {
  const task = `channel:${channelId}`;
  setBusy(task, continuation ? 'Loading older uploads…' : 'Loading this channel’s uploads…');
  let tabId: number | undefined;
  try {
    tabId = await openTab(`https://www.youtube.com/channel/${channelId}/videos`);
    const page = (await sendWhenReady(tabId, { type: 'channelPages', channelId, continuation, pages })) as ChannelPage;
    return await saveChannelPage(channelId, continuation, page);
  } finally {
    clearBusy(task);
    if (tabId !== undefined) {
      void closeTab(tabId);
    }
  }
}

async function saveChannelPage(
  channelId: string,
  continuation: string | undefined,
  page: ChannelPage,
): Promise<ChannelUploads> {
  const key = `channel:${channelId}`;
  const prev = continuation ? ((await browser.storage.local.get(key))[key] as ChannelUploads | undefined) : undefined;
  const seen = new Set(prev?.items.map((i) => i.videoId));
  const uploads: ChannelUploads = {
    v: 2,
    channelId,
    channelName: page.channelName ?? prev?.channelName,
    fetchedAt: prev?.fetchedAt ?? Date.now(),
    items: [...(prev?.items ?? []), ...page.items.filter((i) => !seen.has(i.videoId))],
    continuation: page.continuation,
  };
  await browser.storage.local.set({ [key]: uploads });
  return uploads;
}

// ---------- Discover ----------

let discovering = false;

function discoverProgress(text: string, done = false): void {
  if (done) {
    clearBusy('discover');
  } else {
    setBusy('discover', text);
  }
  void tell({ type: 'discoverProgress', text, done });
}

/** Runs one Discover job in a single background YouTube tab, one at a time. */
async function inDiscoverTab(job: (tabId: number) => Promise<string>): Promise<void> {
  if (discovering) {
    return;
  }
  discovering = true;
  discoverProgress('Opening YouTube…');
  let tabId: number | undefined;
  try {
    tabId = await openTab('https://www.youtube.com/feed/history');
    discoverProgress(await job(tabId), true);
  } catch (e) {
    discoverProgress(`Failed: ${e instanceof Error ? e.message : String(e)}`, true);
  } finally {
    discovering = false;
    if (tabId !== undefined) {
      void closeTab(tabId);
    }
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Loads the newest uploads of each channel into its cache, the same cache the channel page uses. */
function scanChannels(channelIds: string[], pages: number): Promise<void> {
  return inDiscoverTab(async (tabId) => {
    let failed = 0;
    for (const [i, channelId] of channelIds.entries()) {
      discoverProgress(`Reading uploads of channel ${i + 1} of ${channelIds.length}…`);
      try {
        const page = (await sendWhenReady(tabId, { type: 'channelPages', channelId, pages })) as ChannelPage;
        await saveChannelPage(channelId, undefined, page);
      } catch (e) {
        failed++;
        console.log('[Tubarium] scan failed for', channelId, e);
      }
      await pause(800);
    }
    return `Read ${channelIds.length - failed} channels${failed ? ` (${failed} failed)` : ''}.`;
  });
}

/** Asks YouTube what it suggests next to each video you finished, and stores the lists. */
function findRelated(seeds: RelatedSeed[]): Promise<void> {
  return inDiscoverTab(async (tabId) => {
    const sets: StoredRelated['sets'] = [];
    for (const [i, seed] of seeds.entries()) {
      discoverProgress(`Reading suggestions for ${i + 1} of ${seeds.length}: ${seed.title}`);
      try {
        const items = (await sendWhenReady(tabId, { type: 'relatedVideos', videoId: seed.videoId })) as HistoryItem[];
        sets.push({ seed, items });
      } catch (e) {
        console.log('[Tubarium] related failed for', seed.videoId, e);
      }
      await pause(800);
    }
    await browser.storage.local.set({ discoverRelated: { fetchedAt: Date.now(), sets } satisfies StoredRelated });
    return `Read suggestions for ${sets.length} of ${seeds.length} videos you finished.`;
  });
}

/** Opens a YouTube page in a background tab and waits for it to load. */
async function openTab(url: string): Promise<number> {
  const tab = await browser.tabs.create({ url, active: false });
  await new Promise<void>((resolve) => {
    const done = (id: number, info: browser.tabs._OnUpdatedChangeInfo) => {
      if (id === tab.id && info.status === 'complete') {
        browser.tabs.onUpdated.removeListener(done);
        resolve();
      }
    };
    browser.tabs.onUpdated.addListener(done);
    setTimeout(() => {
      browser.tabs.onUpdated.removeListener(done);
      resolve();
    }, 20000);
  });
  return tab.id!;
}

async function closeTab(tabId: number): Promise<void> {
  try {
    await browser.tabs.remove(tabId);
  } catch {
    // It was closed already.
  }
}

/** The content script may not be loaded yet in a fresh tab, so retry for a while. */
async function sendWhenReady(tabId: number, msg: Message): Promise<unknown> {
  for (let i = 0; i < 40; i++) {
    try {
      // A "receiving end does not exist" error means the script isn't there yet;
      // anything the script itself throws is passed on.
      return (await browser.tabs.sendMessage(tabId, msg)) as unknown;
    } catch (e) {
      if (!/Receiving end does not exist|Could not establish connection/i.test(String(e))) {
        throw e;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('Could not reach the page in the background tab. Open it once yourself and try again.');
}
