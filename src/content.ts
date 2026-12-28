// Runs on youtube.com. Reads the signed-in user's watch history the same way
// the history page does: the first page from the page's own data, later pages
// from YouTube's internal "browse" endpoint with the continuation token.
import {
  extractInitialData,
  extractYtcfg,
  parseChannelList,
  parseHistory,
  type ChannelItem,
  type HistoryItem,
  type Ytcfg,
} from './parse.ts';
import type { ChannelPage, Message, SyncProgress } from './messages.ts';
import { setupCleanMode } from './clean.ts';
import { setupWatchTracking } from './track.ts';
import { labelToDate } from './dates.ts';
import { tell } from './tell.ts';

setupCleanMode();
setupWatchTracking();

const MAX_PAGES = 500;
const PAGE_DELAY_MS = 600;
/** In a quick sync, stop after this many already-known videos in a row. */
const KNOWN_STREAK_STOP = 40;

// In Firefox, content-script fetch runs with the extension's identity;
// content.fetch makes the request as the page itself, with its cookies.
const pageWorld = (globalThis as { content?: { fetch: typeof fetch } }).content;
const pageFetch: typeof fetch = pageWorld?.fetch?.bind(pageWorld) ?? fetch.bind(globalThis);

browser.runtime.onMessage.addListener((raw: unknown) => {
  const msg = raw as Message;
  if (msg.type === 'runSync') {
    void runSync(msg.full, new Set(msg.knownIds), new Set(msg.knownLikes ?? []));
    return Promise.resolve(true);
  }
  if (msg.type === 'channelPages') {
    return channelPages(msg.channelId, msg.continuation, msg.pages);
  }
  if (msg.type === 'relatedVideos') {
    return relatedVideos(msg.videoId);
  }
});

/**
 * What YouTube suggests next to a video (the "Up next" column), read from the
 * same endpoint the watch page uses. Nothing is played, so this adds nothing to your history.
 */
async function relatedVideos(videoId: string): Promise<HistoryItem[]> {
  const { cfg } = await loadFirstPage(location.pathname);
  const data = (await innertube(cfg, 'next', { videoId })) as
    { contents?: { twoColumnWatchNextResults?: { secondaryResults?: unknown } } } | undefined;
  const side = data?.contents?.twoColumnWatchNextResults?.secondaryResults ?? data;
  const items = parseHistory(side).items.filter((i) => i.videoId !== videoId);
  log('related to', videoId, items.length);
  return items;
}

function report(progress: SyncProgress): void {
  void tell({ type: 'progress', progress });
}

async function save(items: HistoryItem[], first: boolean): Promise<number> {
  const now = new Date();
  const dated = items.map((it) => ({ ...it, watchedDate: labelToDate(it.dayLabel, now) }));
  return (
    ((await browser.runtime.sendMessage({ type: 'saveBatch', items: dated, first } satisfies Message)) as number) ?? 0
  );
}

async function runSync(full: boolean, known: Set<string>, knownLikes: Set<string>): Promise<void> {
  const progress: SyncProgress = { state: 'running', pages: 0, found: 0, added: 0 };
  try {
    const { cfg, data } = await loadFirstPage('/feed/history');
    log('first page loaded', { loggedIn: cfg.LOGGED_IN, hasData: !!data });
    if (cfg.LOGGED_IN === false) {
      throw new Error('Not signed in to YouTube in this Firefox.');
    }
    if (!data) {
      throw new Error('Could not find the history data on the page. YouTube may have changed its layout.');
    }

    let page = parseHistory(data);
    let streak = 0;
    for (;;) {
      progress.pages++;
      progress.found += page.items.length;
      progress.added += await save(page.items, progress.pages === 1);
      for (const it of page.items) {
        streak = known.has(it.videoId) ? streak + 1 : 0;
      }
      report({ ...progress });

      if (!page.continuation || progress.pages >= MAX_PAGES) {
        break;
      }
      if (!full && streak >= KNOWN_STREAK_STOP) {
        break;
      }
      await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
      const next = await browse(cfg, page.continuation);
      page = parseHistory(next, page.lastDayLabel);
      log('page', progress.pages + 1, 'items', page.items.length, 'more', !!page.continuation);
    }
    await syncSubscriptions(cfg, progress);
    await syncLikes(cfg, progress, full, knownLikes);
    report({ ...progress, state: 'done' });
  } catch (e) {
    log('sync failed', e);
    report({ ...progress, state: 'error', message: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * Reads up to `pages` pages of a channel's Videos tab, newest first. Starts from
 * the tab itself, or from `continuation` to load older uploads.
 */
async function channelPages(channelId: string, continuation: string | undefined, pages: number): Promise<ChannelPage> {
  const { cfg, data } = await loadFirstPage(`/channel/${channelId}/videos`);
  const result: ChannelPage = { items: [] };
  let page;
  if (continuation) {
    page = parseHistory(await browse(cfg, continuation));
  } else {
    if (!data) {
      throw new Error('Could not read the channel page.');
    }
    result.channelName = (data as { metadata?: { channelMetadataRenderer?: { title?: string } } }).metadata
      ?.channelMetadataRenderer?.title;
    page = parseHistory(data);
  }
  for (let n = 1; ; n++) {
    result.items.push(...page.items);
    result.continuation = page.continuation;
    if (!page.continuation || n >= pages) {
      break;
    }
    await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
    page = parseHistory(await browse(cfg, page.continuation));
  }
  log('channel', channelId, 'uploads read', result.items.length, 'more', !!result.continuation);
  return result;
}

const FEED_PAGES = 4;

/**
 * Reads the channels you subscribe to (/feed/channels) and the newest uploads
 * from them (/feed/subscriptions). A failure here doesn't fail the history sync.
 */
async function syncSubscriptions(cfg: Ytcfg, progress: SyncProgress): Promise<void> {
  try {
    report({ ...progress, message: 'Reading your subscriptions…' });
    const first = await loadFirstPage('/feed/channels');
    const channels: ChannelItem[] = [];
    let page = parseChannelList(first.data);
    for (let n = 0; n < 100; n++) {
      channels.push(...page.channels);
      if (!page.continuation) {
        break;
      }
      await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
      page = parseChannelList(await browse(cfg, page.continuation));
    }
    log('subscriptions', channels.length);
    await browser.runtime.sendMessage({ type: 'saveSubs', channels } satisfies Message);

    report({ ...progress, message: 'Reading new uploads from your subscriptions…' });
    const feedFirst = await loadFirstPage('/feed/subscriptions');
    const items: HistoryItem[] = [];
    let feed = parseHistory(feedFirst.data);
    for (let n = 1; ; n++) {
      items.push(...feed.items);
      if (!feed.continuation || n >= FEED_PAGES) {
        break;
      }
      await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
      feed = parseHistory(await browse(cfg, feed.continuation));
    }
    log('subscription feed items', items.length);
    await browser.runtime.sendMessage({ type: 'saveFeed', items } satisfies Message);
  } catch (e) {
    log('subscriptions failed', e);
    progress.message = `History synced, but reading subscriptions failed: ` +
      `${e instanceof Error ? e.message : String(e)}`;
  }
}

const LIKES_MAX_PAGES = 100;

/**
 * Reads your Liked videos playlist (/playlist?list=LL), newest like first. A quick
 * sync stops at the first page whose likes are all known; a full sync, or the
 * first one, reads it all so unliked videos drop out. A failure doesn't fail the sync.
 */
async function syncLikes(cfg: Ytcfg, progress: SyncProgress, full: boolean, known: Set<string>): Promise<void> {
  try {
    report({ ...progress, message: 'Reading your liked videos…' });
    const first = await loadFirstPage('/playlist?list=LL');
    const items: HistoryItem[] = [];
    let page = parseHistory(first.data);
    let complete = false;
    for (let n = 1; ; n++) {
      items.push(...page.items);
      if (!page.continuation) {
        complete = true;
        break;
      }
      if (n >= LIKES_MAX_PAGES) {
        break;
      }
      if (!full && known.size && page.items.every((i) => known.has(i.videoId))) {
        break;
      }
      await new Promise((r) => setTimeout(r, PAGE_DELAY_MS));
      page = parseHistory(await browse(cfg, page.continuation));
    }
    log('liked videos', items.length, 'complete', complete);
    if (items.length) {
      await browser.runtime.sendMessage({ type: 'saveLikes', items, complete } satisfies Message);
    }
  } catch (e) {
    log('likes failed', e);
    progress.message = `${progress.message ? `${progress.message} ` : ''}Reading your liked videos failed: ` +
      `${e instanceof Error ? e.message : String(e)}`;
  }
}

/** The page's own global variables that are read here. */
interface PageGlobals {
  ytInitialData?: unknown;
  ytcfg?: { data_?: unknown };
  JSON: JSON;
}

/** Copies a page object into the content script's world. */
function fromPage<T>(get: (w: PageGlobals) => unknown): T | undefined {
  try {
    const w = (window as { wrappedJSObject?: PageGlobals }).wrappedJSObject ?? (window);
    const v = get(w);
    return v == null ? undefined : (JSON.parse(w.JSON.stringify(v)) as T);
  } catch (e) {
    log('could not read page variable', e);
    return undefined;
  }
}

/**
 * Prefers the data the history page already holds (this tab was opened on it),
 * and falls back to downloading the page and parsing its HTML.
 */
async function loadFirstPage(path: string): Promise<{ cfg: Ytcfg; data: unknown }> {
  if (location.pathname === path) {
    const data = fromPage((w) => w.ytInitialData);
    const cfg = fromPage<Ytcfg>((w) => w.ytcfg?.data_);
    if (data && cfg) {
      return { cfg, data };
    }
  }
  const html = await (await pageFetch(path, { credentials: 'include' })).text();
  return { cfg: extractYtcfg(html), data: extractInitialData(html) };
}

function log(...args: unknown[]): void {
  console.log('[Tubarium]', ...args);
}

function browse(cfg: Ytcfg, continuation: string): Promise<unknown> {
  return innertube(cfg, 'browse', { continuation });
}

/** Calls one of YouTube's internal /youtubei/v1 endpoints, signed like the web client. */
async function innertube(cfg: Ytcfg, endpoint: string, body: Record<string, unknown>): Promise<unknown> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Origin': location.origin,
    'X-Goog-AuthUser': String(cfg.SESSION_INDEX ?? 0),
    'X-Youtube-Client-Name': String(cfg.INNERTUBE_CONTEXT_CLIENT_NAME ?? 1),
    'X-Youtube-Client-Version': String(
      cfg.INNERTUBE_CLIENT_VERSION ?? cfg.INNERTUBE_CONTEXT?.client?.clientVersion ?? '',
    ),
  };
  const auth = await authHeader();
  if (auth) {
    headers.Authorization = auth;
  }
  if (cfg.DELEGATED_SESSION_ID) {
    headers['X-Goog-PageId'] = String(cfg.DELEGATED_SESSION_ID);
  }
  if (cfg.VISITOR_DATA) {
    headers['X-Goog-Visitor-Id'] = String(cfg.VISITOR_DATA);
  }

  const key = cfg.INNERTUBE_API_KEY ? `&key=${encodeURIComponent(cfg.INNERTUBE_API_KEY)}` : '';
  const res = await pageFetch(`/youtubei/v1/${endpoint}?prettyPrint=false${key}`, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({ context: cfg.INNERTUBE_CONTEXT, ...body }),
  });
  if (!res.ok) {
    throw new Error(`YouTube answered ${res.status} on ${endpoint}.`);
  }
  return res.json();
}

/** The SAPISIDHASH header YouTube's own web client sends on signed-in requests. */
async function authHeader(): Promise<string | undefined> {
  const cookies = Object.fromEntries(
    document.cookie.split('; ').map((c) => {
      const i = c.indexOf('=');
      return [c.slice(0, i), c.slice(i + 1)];
    }),
  );
  const ts = Math.floor(Date.now() / 1000);
  const parts: string[] = [];
  for (const [name, label] of [
    ['SAPISID', 'SAPISIDHASH'],
    ['__Secure-1PAPISID', 'SAPISID1PHASH'],
    ['__Secure-3PAPISID', 'SAPISID3PHASH'],
  ] as const) {
    const value = cookies[name];
    if (value) {
      parts.push(`${label} ${ts}_${await sha1(`${ts} ${value} ${location.origin}`)}`);
    }
  }
  return parts.length ? parts.join(' ') : undefined;
}

async function sha1(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
