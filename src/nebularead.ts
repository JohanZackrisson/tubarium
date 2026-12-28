// Runs on nebula.tv, in the tab the extension opens during a sync. Reads the channels
// you follow and your Watch History the way Nebula's own Library page does, signed in as you. The
// sign-in is only sent to Nebula, and never leaves this page or gets stored.
import type { NebulaChannel } from './nebula.ts';
import { patiently, toChannel, type NebulaItem } from './nebulafetch.ts';
import { toPlay, type NebulaHistoryItem, type NebulaPlay, type NebulaProgress } from './nebulahistory.ts';

const AUTH = 'https://users.api.nebula.app/api/v1/authorization/';
const API = 'https://content.api.nebula.app/';
const MAX_PAGES = 200;
const PAGE_DELAY_MS = 300;
/** How many clips Nebula's site asks progress for at a time. */
const PROGRESS_BATCH = 20;

interface HistoryPage {
  results: NebulaHistoryItem[];
  next?: string | null;
}

export interface NebulaHistoryRead {
  signedIn: boolean;
  plays: NebulaPlay[];
  /** The channels you follow, or undefined if they couldn't be read. */
  follows?: NebulaChannel[];
  /** Entries whose progress couldn't be read. */
  skipped: number;
}

// Requests go out as the page itself; see content.ts.
const pageWorld = (globalThis as { content?: { fetch: typeof fetch } }).content;
const pageFetch: typeof fetch = pageWorld?.fetch?.bind(pageWorld) ?? fetch.bind(globalThis);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The channels you follow. Throws if it can't read all of them. */
export async function readFollows(get: (url: string) => Promise<unknown>): Promise<NebulaChannel[]> {
  const out: NebulaChannel[] = [];
  let url: string | null = `${API}video_channels/?following=true&page_size=100`;
  for (let n = 0; url && n < MAX_PAGES; n++) {
    if (n) {
      await pause(PAGE_DELAY_MS);
    }
    const page = (await get(url)) as { results?: NebulaItem[]; next?: string | null } | undefined;
    if (!Array.isArray(page?.results)) {
      throw new Error('Nebula’s list of channels had an unexpected format.');
    }
    out.push(...page.results.map(toChannel).filter((c) => c !== undefined));
    url = page.next ?? null;
  }
  return out;
}

/**
 * `known` is slug -> time of the play we already have.
 * Unless `full`, stops at the first page that holds nothing newer.
 */
export async function readNebulaHistory(
  known: Record<string, number>,
  full: boolean,
  onPage: (clips: number) => void,
): Promise<NebulaHistoryRead> {
  const cookie = document.cookie.split('; ').find((c) => c.startsWith('nebula_auth.apiToken='));
  const result: NebulaHistoryRead = { signedIn: false, plays: [], skipped: 0 };
  if (!cookie) {
    return result;
  }
  const session = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));

  let pass = '';
  const authorize = async () => {
    const res = await pageFetch(AUTH, { method: 'POST', headers: { Authorization: `Token ${session}` } });
    if (res.status === 401 || res.status === 403) {
      return false;
    }
    if (!res.ok) {
      throw new Error(`Nebula answered ${res.status} on sign-in.`);
    }
    pass = String(((await res.json()) as { token?: string } | undefined)?.token ?? '');
    return !!pass;
  };
  if (!(await authorize())) {
    return result;
  }
  result.signedIn = true;

  // Waits when Nebula says it's asked too much, instead of giving up halfway.
  const ask = (url: string) => patiently(() => pageFetch(url, { headers: { Authorization: `Bearer ${pass}` } }));
  const get = async (url: string): Promise<unknown> => {
    if (!url.startsWith(API)) {
      throw new Error('Unexpected address from Nebula.');
    }
    let res = await ask(url);
    // The pass only lasts a while; get a new one once.
    if (res.status === 401 && (await authorize())) {
      res = await ask(url);
    }
    if (!res.ok) {
      throw new Error(`Nebula answered ${res.status}.`);
    }
    return res.json();
  };

  try {
    result.follows = await readFollows(get);
  } catch (e) {
    // The history can still be read.
    console.log('[Tubarium] Nebula: could not read the channels you follow', e);
  }

  let url: string | null = `${API}video_episodes/?progress=any_progress&ordering=-progress&page_size=100`;
  for (let n = 0; url && n < MAX_PAGES; n++) {
    if (n) {
      await pause(PAGE_DELAY_MS);
    }
    const page = (await get(url)) as HistoryPage | undefined;
    if (!page || !Array.isArray(page.results)) {
      throw new Error('Nebula’s history had an unexpected format.');
    }
    const progress = new Map<string | undefined, NebulaProgress>();
    for (const e of page.results) {
      if (e.engagement?.progress) {
        progress.set(e.id, e.engagement.progress);
      }
    }
    const missing = page.results.map((e) => e.id).filter((id) => id && !progress.has(id));
    for (let i = 0; i < missing.length; i += PROGRESS_BATCH) {
      const ids = missing.slice(i, i + PROGRESS_BATCH);
      const got = (await get(
        `${API}video_episodes/engagement/?` +
        `${new URLSearchParams({ ids: ids.join(','), page_size: String(PROGRESS_BATCH) })}`,
      )) as { results?: { id?: string; progress?: NebulaProgress }[] } | undefined;
      for (const r of got?.results ?? []) {
        if (r?.id && r.progress) {
          progress.set(r.id, r.progress);
        }
      }
    }
    // Shows progress, and tells Firefox the background script is still in use.
    onPage(result.plays.length + page.results.length);
    let fresh = 0;
    for (const e of page.results) {
      const play = toPlay(e, progress.get(e.id));
      if (!play) {
        result.skipped++;
      } else {
        if (known[play.slug] === undefined || play.at > known[play.slug]) {
          fresh++;
        }
        result.plays.push(play);
      }
    }
    if (!full && page.results.length && !fresh) {
      break;
    }
    url = page.next ?? null;
  }
  console.log('[Tubarium] Nebula history:', result.plays.length, 'clips read,', result.skipped, 'without progress');
  return result;
}
