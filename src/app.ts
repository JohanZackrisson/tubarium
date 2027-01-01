import { backupFileName, describeData, makeBackup, parseBackup, type Backup, type Stored } from './backup.ts';
import { BUSY_STALE_MS } from './busy.ts';
import type {
  BusyTask,
  ChannelUploads,
  Likes,
  Message,
  StoredRelated,
  StoredVideo,
  SubsFeed,
  Subscriptions,
  SyncProgress,
} from './messages.ts';
import { channelTastes, missedHits, parseViews, pickSeeds, rankRelated, type Upload } from './recommend.ts';
import { markChannelVisited } from './storage.ts';
import type { HistoryItem } from './parse.ts';
import { loadAll } from './storage.ts';
import { channelKey, matchesQuery, subscriptionCheck, summarizeChannels } from './channels.ts';
import { agoToTime, isoDate } from './dates.ts';
import {
  mergeByDate,
  nebulaChannelUrl,
  nebulaVideoUrl,
  sameTitle,
  type NebulaChannel,
  type NebulaDirectory,
  type NebulaEpisode,
  type NebulaEpisodes,
  type NebulaFollows,
  type NebulaMatches,
  type NebulaOnly,
  type NebulaOverrides,
  type NebulaPairs,
} from './nebula.ts';
import { clock, nebulaChannelKey, nebulaChannelSlug, nebulaOnlyId, nebulaOnlySlug } from './nebulahistory.ts';
import { loadThumb, thumbSources } from './thumbs.ts';
import { loadSettings, type Settings } from './settings.ts';
import { tell } from './tell.ts';
import {
  groupTags,
  loadTags,
  saveTags,
  suggestTags,
  tagChannel,
  tagCounts,
  tagLabel,
  untagChannel,
  type TagState,
} from './tags.ts';

const YT = { origins: ['https://www.youtube.com/*'] };
const NEBULA = { origins: ['https://nebula.tv/*', 'https://content.api.nebula.app/*'] };
const AUTO_SYNC_AFTER_MS = 60 * 60 * 1000;
const PAGE_SIZE = 200;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const syncBtn = $<HTMLButtonElement>('sync');
const fullBtn = $<HTMLButtonElement>('full');
const grantBtn = $<HTMLButtonElement>('grant');
const search = $<HTMLInputElement>('search');
const hideShorts = $<HTMLInputElement>('hideShorts');
/** Both are shown on the Settings page, and kept here because every page needs to know if they're ticked. */
const useNebula = el('input', { type: 'checkbox', id: 'useNebula' });
const preferNebula = el('input', { type: 'checkbox', id: 'preferNebula' });
const grantNebulaBtn = $<HTMLButtonElement>('grantNebula');
const status = $('status');
const main = $('main');

let shown = PAGE_SIZE;
const CHANNEL_CACHE_MS = 24 * 60 * 60 * 1000;
type ChannelMode = 'unwatched' | 'all' | 'history';
let channelMode: ChannelMode = 'unwatched';
const channelLoading = new Set<string>();
/** Channels whose uploads were auto-loaded on this visit, so a failed load isn't retried in a loop. */
const channelFailed = new Set<string>();
/** The channel page currently open, so it's marked visited once per visit. */
let visitedThisView: string | undefined;
/** Channel name → id, for videos where YouTube gave only the name. */
let idByName = new Map<string, string>();
const UNTAGGED = '\u0000untagged';
/** Tag filter on the Channels page: channels must have every tag listed; [UNTAGGED] shows untagged ones. */
let tagFilters: string[] = [];
/** Text in the sidebar's "Find or create tag" box. */
let tagQuery = '';
/** Tag groups you've collapsed in the sidebar (lowercase names; '' is the ungrouped section). */
let collapsedGroups = new Set<string>();
const TAG_TYPE = 'application/x-byt-tag';
const CHANNEL_TYPE = 'application/x-byt-channel';
/** Videos you marked as watched without playing them: videoId -> when. Kept apart from your real history. */
let marked: Record<string, number> = {};
/** Videos you said you're not interested in: videoId -> when. Hidden from every list except your history. */
let notInterested: Record<string, number> = {};
/** Your Liked videos on YouTube, read at sync. */
let likes: Likes | undefined;
/** Which of your channels and clips are also on Nebula. */
let nebula: NebulaMatches = { channels: {}, clips: {} };
/** Your channels' clips that aren't on YouTube. */
let nebulaOnly: NebulaOnly = {};
/** The channels you follow on Nebula. */
let follows: NebulaChannel[] = [];
/** Nebula clip → its YouTube version, the other way round from `nebula.clips`. */
let youtubeIds = new Map<string, string>();
/** Your 1–5 star rating per channel id. */
let ratings: Record<string, number> = {};
type ChannelSort = 'new' | 'latest' | 'rating' | 'name';
const SORT_LABELS: Record<ChannelSort, string> = {
  new: 'New uploads first',
  latest: 'Latest upload',
  rating: 'Rating',
  name: 'Name',
};
let channelSort: ChannelSort = 'new';
/** Channels page: show only channels with new uploads. */
let onlyNew = false;

/** Stores a choice you made on the page, and shows the page with it. */
async function saveAndRender(values: Record<string, unknown>): Promise<void> {
  await browser.storage.local.set(values);
  await render();
}

/** Five stars. Click one to rate; click the current rating again to clear it. */
function starWidget(channel: string): HTMLElement {
  const current = ratings[channel] ?? 0;
  const wrap = el('span', {
    className: 'stars',
    title: current ? `Rated ${current} of 5. Click the same star to clear.` : 'Rate this channel',
  });
  for (let n = 1; n <= 5; n++) {
    const b = el('button', { className: n <= current ? 'star on' : 'star', textContent: '★', draggable: false });
    b.setAttribute('aria-label', `${n} star${n > 1 ? 's' : ''}`);
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (n === current) {
        delete ratings[channel];
      } else {
        ratings[channel] = n;
      }
      void saveAndRender({ channelRatings: ratings });
    });
    wrap.append(b);
  }
  return wrap;
}

function sortChannels(list: ChannelCard[]): ChannelCard[] {
  const byNew = (a: ChannelCard, b: ChannelCard) => Number(b.newCount > 0) - Number(a.newCount > 0);
  const byLatest = (a: ChannelCard, b: ChannelCard) => (b.lastUploadAt ?? 0) - (a.lastUploadAt ?? 0);
  const byName = (a: ChannelCard, b: ChannelCard) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  const byRating = (a: ChannelCard, b: ChannelCard) => (ratings[b.key] ?? 0) - (ratings[a.key] ?? 0);
  const order = {
    new: [byNew, byLatest, byName],
    latest: [byLatest, byName],
    rating: [byRating, byNew, byLatest, byName],
    name: [byName],
  }[channelSort];
  return [...list].sort((a, b) => {
    for (const cmp of order) {
      const r = cmp(a, b);
      if (r) {
        return r;
      }
    }
    return 0;
  });
}

/** A video counts as played once you've reached close to the end. */
const PLAYED_PERCENT = 90;

/** A clip's ids on both sites: what you did with it on one counts for the other. */
function idsOf(videoId: string): string[] {
  const slug = nebulaOnlySlug(videoId);
  const other = slug ? youtubeIds.get(slug) : nebula.clips[videoId] && nebulaOnlyId(nebula.clips[videoId].slug);
  return other ? [videoId, other] : [videoId];
}
const isMarkedWatched = (videoId: string) => idsOf(videoId).some((id) => marked[id]);
const isNotInterested = (videoId: string) => idsOf(videoId).some((id) => notInterested[id]);

/**
 * Played = marked by you, or watched to at least 90%. `seenPercent` is the resume
 * bar YouTube showed on the upload itself. A history entry with no progress
 * information at all counts as played, since there's no way to tell.
 */
function isSeen(videoId: string, videos: Record<string, StoredVideo>, seenPercent?: number): boolean {
  if (isMarkedWatched(videoId) || isNotInterested(videoId) || idsOf(videoId).some((id) => likes?.videos[id])) {
    return true;
  }
  const percent = progressOf(videoId, videos, seenPercent);
  if (percent !== undefined) {
    return percent >= PLAYED_PERCENT;
  }
  return idsOf(videoId).some((id) => videos[id]);
}

/** The furthest you've got in a video, from your history or the upload's own resume bar. */
function progressOf(videoId: string, videos: Record<string, StoredVideo>, seenPercent?: number): number | undefined {
  const p = Math.max(...idsOf(videoId).map((id) => videos[id]?.progressPercent ?? -1), seenPercent ?? -1);
  return p >= 0 ? p : undefined;
}

async function setNotInterested(v: Video, on: boolean): Promise<void> {
  if (on) {
    notInterested[v.videoId] = Date.now();
  } else {
    for (const id of idsOf(v.videoId)) {
      delete notInterested[id];
    }
  }
  await browser.storage.local.set({ notInterested });
  await render();
  if (!on) {
    status.textContent = '';
    return;
  }
  const undo = el('a', { href: '#', textContent: 'Undo' });
  undo.addEventListener('click', (e) => {
    e.preventDefault();
    void setNotInterested(v, false);
  });
  status.replaceChildren(`Marked “${v.title || v.videoId}” as not interested. `, undo);
}

async function setMarked(ids: string[], on: boolean): Promise<void> {
  const now = Date.now();
  for (const id of ids) {
    if (on) {
      marked[id] = now;
    } else {
      for (const same of idsOf(id)) {
        delete marked[same];
      }
    }
  }
  await browser.storage.local.set({ markedWatched: marked });
  await render();
}

// ---------- elements ----------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string | undefined)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) {
    if (c !== undefined) {
      node.append(c);
    }
  }
  return node;
}

type Video = HistoryItem & Partial<StoredVideo> & { publishedAt?: number };

/** A clip from Nebula's lists, in the form the pages show. */
function nebulaVideo(c: NebulaEpisode, channelId?: string): Video {
  return {
    videoId: nebulaOnlyId(c.slug),
    title: c.title,
    channelId,
    isShort: false,
    duration: c.duration ? clock(c.duration) : undefined,
    publishedAt: c.publishedAt,
    thumbnail: c.thumbnail,
  };
}

/** Records which YouTube clip a Nebula clip is the same as, or null for none. Undefined forgets what you said. */
async function setPair(slug: string, videoId: string | null | undefined): Promise<void> {
  const pairs = ((await browser.storage.local.get('nebulaPairs')).nebulaPairs as NebulaPairs | undefined) ?? {};
  if (videoId === undefined) {
    delete pairs[slug];
  } else {
    pairs[slug] = videoId;
  }
  // The background script sees this change and matches again.
  await browser.storage.local.set({ nebulaPairs: pairs });
}

/** Takes back a match: yours is forgotten, one Tubarium made is ruled out. */
async function unpair(slug: string): Promise<void> {
  const pairs = (await browser.storage.local.get('nebulaPairs')).nebulaPairs as NebulaPairs | undefined;
  await setPair(slug, typeof pairs?.[slug] === 'string' ? undefined : null);
}

/** A button on a Nebula-only clip that lets you point out the same clip among the channel's YouTube uploads. */
function pairButton(v: Video, slug: string, uploads: Video[]): HTMLElement {
  const btn = el('button', {
    className: 'secondary mark',
    textContent: 'Also on YouTube…',
    title: 'Pick its YouTube version, so the two are shown as one clip',
  });
  btn.addEventListener('click', () => {
    const apart = (u: Video) => Math.abs((u.publishedAt ?? 0) - (v.publishedAt ?? 0));
    const nearest = [...uploads].sort((a, b) => apart(a) - apart(b)).slice(0, 25);
    const pick = el('select', { className: 'sort same-clip' },
      el('option', { value: '', textContent: 'Which upload is it?' }),
      ...nearest.map((u) => el('option', {
        value: u.videoId,
        textContent: [u.title, u.duration, u.publishedText].filter(Boolean).join(' · '),
      })));
    pick.addEventListener('change', () => {
      const videoId = pick.value;
      pick.blur();
      if (videoId) {
        void setPair(slug, videoId);
      }
    });
    btn.replaceWith(pick);
    pick.focus();
  });
  return btn;
}

/** Where a click opens the clip: Nebula if it's there and you prefer that, otherwise YouTube. */
function watchUrl(v: Video): string {
  const only = nebulaOnlySlug(v.videoId);
  if (only) {
    return nebulaVideoUrl(only);
  }
  const n = nebula.clips[v.videoId];
  return n && preferNebula.checked ? nebulaVideoUrl(n.slug) : youtubeUrl(v);
}

function nebulaBadge(title: string): HTMLElement {
  return el('span', { className: 'tag nebula', textContent: 'Nebula', title });
}

/** Opens on youtube.com with the extension's clean mode (see clean.ts). */
function youtubeUrl(v: Video): string {
  return v.isShort
    ? `https://www.youtube.com/shorts/${v.videoId}`
    : `https://www.youtube.com/watch?v=${v.videoId}&byt=1`;
}

function thumb(v: Video): HTMLElement {
  const img = el('img', { loading: 'lazy', alt: '' });
  loadThumb(img, thumbSources(v.thumbnail, nebulaOnlySlug(v.videoId) ? undefined : v.videoId));
  return el('div', { className: 'thumb' },
    img,
    v.duration ? el('span', { className: 'dur', textContent: v.duration }) : undefined,
    v.progressPercent ? progressBar(v.progressPercent) : undefined);
}

function channelHref(key: string): string {
  return `#channel=${encodeURIComponent(key)}`;
}

/** One video. The thumbnail and title open the video; the channel name opens its channel page. */
function videoRow(
  v: Video,
  opts: {
    watched?: boolean;
    showChannel?: boolean;
    markable?: boolean;
    why?: string;
    subscribed?: boolean;
    history?: boolean;
    /** On a channel page: its YouTube uploads without a Nebula version, to correct the matches with. */
    unmatched?: Video[];
  } = {},
): HTMLLIElement {
  const link = () => el('a', { href: watchUrl(v), target: '_blank', rel: 'noreferrer' });
  const title = link();
  title.className = 'title';
  title.textContent = v.title || v.videoId;
  const titleLine = el('div', {}, title);
  if (v.isShort) {
    titleLine.append(el('span', { className: 'tag', textContent: 'Short' }));
  }
  if (likes?.videos[v.videoId]) {
    titleLine.append(el('span', { className: 'tag liked', textContent: '👍 Liked' }));
  }
  const onNebula = nebula.clips[v.videoId];
  const onlySlug = nebulaOnlySlug(v.videoId);
  if (onlySlug) {
    titleLine.append(nebulaBadge(youtubeIds.has(onlySlug) ? 'On Nebula' : 'On Nebula. No YouTube version found.'));
  }
  if (onNebula) {
    titleLine.append(nebulaBadge(`On Nebula as “${onNebula.title}”`));
  }
  if (opts.subscribed !== undefined) {
    titleLine.append(
      el('span', {
        className: opts.subscribed ? 'tag sub' : 'tag not-sub',
        textContent: opts.subscribed ? 'Subscribed' : 'Not subscribed',
      }),
    );
  }
  const isMarked = isMarkedWatched(v.videoId);
  if (opts.watched) {
    titleLine.append(
      el('span', {
        className: 'tag',
        textContent: isMarked && !opts.markable ? 'Watched' : isMarked ? 'Marked watched' : 'Watched',
      }),
    );
  }
  const meta = el('div', { className: 'meta' });
  const key = v.channelId ?? (v.channelName ? idByName.get(v.channelName) : undefined) ?? channelKey(v);
  const parts: (string | Node)[] = [];
  if (opts.showChannel !== false && v.channelName) {
    parts.push(
      key ? el('a', { className: 'chan', href: channelHref(key), textContent: v.channelName }) : v.channelName,
    );
  }
  for (const t of [publishedLabel(v), watchedText(v), progressLabel(v), v.viewCountText]) {
    if (t) {
      parts.push(t);
    }
  }
  // The other site, for when you'd rather watch it there this time.
  if (onNebula) {
    parts.push(el('a', {
      className: 'chan', target: '_blank', rel: 'noreferrer',
      href: preferNebula.checked ? youtubeUrl(v) : nebulaVideoUrl(onNebula.slug),
      textContent: preferNebula.checked ? 'Watch on YouTube' : 'Watch on Nebula',
    }));
  }
  const onYouTube = onlySlug ? youtubeIds.get(onlySlug) : undefined;
  if (onYouTube) {
    parts.push(el('a', {
      className: 'chan', target: '_blank', rel: 'noreferrer',
      href: youtubeUrl({ ...v, videoId: onYouTube }), textContent: 'Watch on YouTube',
    }));
  }
  if (onNebula && opts.unmatched && !sameTitle(onNebula.title, v.title)) {
    const wrong = el('a', {
      className: 'chan', href: '#', textContent: 'Not the same clip', title: `On Nebula as “${onNebula.title}”`,
    });
    wrong.addEventListener('click', (e) => {
      e.preventDefault();
      void unpair(onNebula.slug);
    });
    parts.push(wrong);
  }
  parts.forEach((p, i) => meta.append(...(i ? [' · ', p] : [p])));
  const thumbLink = link();
  thumbLink.append(thumb(v));
  const text = el('div', {}, titleLine, meta);
  if (opts.why) {
    text.append(el('div', { className: 'why', textContent: opts.why }));
  }
  // Videos in your real history can't be unmarked; ones you only marked can.
  if (opts.markable && (!opts.watched || isMarked)) {
    const btn = el('button', { className: 'secondary mark', textContent: isMarked ? 'Unmark' : 'Mark watched' });
    btn.addEventListener('click', () => void setMarked([v.videoId], !isMarked));
    text.append(btn);
  }
  if (opts.history) {
    const off = isNotInterested(v.videoId);
    if (off) {
      titleLine.append(el('span', { className: 'tag', textContent: 'Not interested' }));
    }
    const no = el('button', {
      className: 'secondary mark',
      textContent: off ? 'Interested after all' : 'Not interested',
      title: off ? 'Use this clip for recommendations again' : 'Stop using this clip for recommendations',
    });
    no.addEventListener('click', () => void setNotInterested(v, !off));
    text.append(no);
  }
  if (opts.markable && !opts.watched) {
    const no = el('button', {
      className: 'secondary mark',
      textContent: 'Not interested',
      title: 'Hide this clip from your channel lists and Discover',
    });
    no.addEventListener('click', () => void setNotInterested(v, true));
    text.append(' ', no);
  }
  if (onlySlug && opts.unmatched?.length) {
    text.append(' ', pairButton(v, onlySlug, opts.unmatched));
  }
  return el(
    'li',
    { className: opts.watched || (opts.history && isNotInterested(v.videoId)) ? 'video seen' : 'video' },
    thumbLink,
    text,
  );
}

function progressBar(percent: number): HTMLElement {
  const fill = el('div');
  fill.style.width = `${percent}%`;
  return el('div', { className: 'progress', title: `${percent}% watched` }, fill);
}

/** "Finished" from 90% on, otherwise "45% watched". */
function progressLabel(v: Video): string | undefined {
  if (v.progressPercent === undefined) {
    return undefined;
  }
  return v.progressPercent >= PLAYED_PERCENT ? 'Finished' : `${v.progressPercent}% watched`;
}

// ---------- dates ----------

/** "Posted 3 Dec 2026 (10 days ago)". YouTube only gives a relative age, so older dates are approximate. */
function publishedLabel(v: Video): string | undefined {
  if (!v.publishedAt) {
    return v.publishedText;
  }
  const date = new Date(v.publishedAt).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  // Nebula gives the exact date.
  const approx = !nebulaOnlySlug(v.videoId) && Date.now() - v.publishedAt > 30 * 86_400_000 ? '~' : '';
  return `Posted ${approx}${date}${v.publishedText ? ` (${v.publishedText})` : ''}`;
}

function parseIso(d: string): Date {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day);
}

function dayHeading(d: string): string {
  const today = new Date();
  if (d === isoDate(today)) {
    return 'Today';
  }
  if (d === isoDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) {
    return 'Yesterday';
  }
  const date = parseIso(d);
  return date.toLocaleDateString(undefined, {
    weekday: 'long', day: 'numeric', month: 'long',
    ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** "Watched 21:04" when we recorded the exact time that day, otherwise the date. */
function watchedText(v: Video): string | undefined {
  if (v.watchedAt && isoDate(new Date(v.watchedAt)) === v.watchedDate) {
    return `Watched ${new Date(v.watchedAt).toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })}`;
  }
  if (v.watchedDate) {
    return `Watched ${parseIso(v.watchedDate).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    })}`;
  }
  return undefined;
}

// ---------- views ----------

type Route =
  | { view: 'history' }
  | { view: 'channels' }
  | { view: 'discover' }
  | { view: 'settings' }
  | { view: 'channel'; key: string };

function route(): Route {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h === 'channels') {
    return { view: 'channels' };
  }
  if (h === 'discover') {
    return { view: 'discover' };
  }
  if (h === 'settings') {
    return { view: 'settings' };
  }
  if (h.startsWith('channel=')) {
    return { view: 'channel', key: h.slice('channel='.length) };
  }
  return { view: 'history' };
}

/** Which render drew last; they're numbered in the order they started. */
let rendersStarted = 0;
let lastDrawn = 0;
/** Ask after every wait: false once you've gone to another page, or a newer render has drawn this one. */
type MayDraw = () => boolean;

async function render(): Promise<void> {
  renderPending = false;
  const n = ++rendersStarted;
  const hash = location.hash;
  const mayDraw = () => {
    if (location.hash !== hash || n < lastDrawn) {
      return false;
    }
    lastDrawn = n;
    return true;
  };
  const r = route();
  const navView = r.view === 'channel' ? 'channels' : r.view;
  for (const a of document.querySelectorAll<HTMLAnchorElement>('nav a')) {
    a.classList.toggle('active', a.dataset.view === navView);
  }
  document.body.classList.toggle('on-settings', r.view === 'settings');
  search.placeholder =
    r.view === 'channels'
      ? 'Search your channels'
      : r.view === 'channel'
        ? 'Search this channel'
        : r.view === 'discover'
          ? 'Search these suggestions'
          : 'Search your history';
  const data = await loadAll();
  const extra = await browser.storage.local.get([
    'nebulaMatches',
    'nebulaOnly',
    'nebulaFollows',
    'likes',
    'markedWatched',
    'notInterested',
    'channelRatings',
    'channelSort',
    'channelOnlyNew',
    'subscriptions',
  ]);
  if (!mayDraw()) {
    return;
  }
  marked = (extra.markedWatched as Record<string, number> | undefined) ?? {};
  notInterested = (extra.notInterested as Record<string, number> | undefined) ?? {};
  likes = extra.likes as Likes | undefined;
  // Turned off, what's stored from Nebula stays for when you turn it on again, but none of it shows.
  const fromNebula = useNebula.checked ? extra : {};
  nebula = (fromNebula.nebulaMatches as NebulaMatches | undefined) ?? { channels: {}, clips: {} };
  youtubeIds = new Map(Object.entries(nebula.clips).map(([id, c]) => [c.slug, id]));
  follows = (fromNebula.nebulaFollows as NebulaFollows | undefined)?.channels ?? [];
  nebulaOnly = (fromNebula.nebulaOnly as NebulaOnly | undefined) ?? {};
  ratings = (extra.channelRatings as Record<string, number> | undefined) ?? {};
  channelSort = (extra.channelSort as ChannelSort | undefined) ?? 'new';
  onlyNew = !!extra.channelOnlyNew;
  idByName = new Map(
    Object.values(data.videos)
      .filter((v) => v.channelId && v.channelName)
      .map((v) => [v.channelName!, v.channelId!]),
  );
  if (r.view === 'settings') {
    await renderSettings(mayDraw);
  } else if (r.view === 'channels') {
    await renderChannels(data.videos, data.order, mayDraw);
  } else if (r.view === 'channel') {
    await renderChannel(r.key, data.videos, data.order, mayDraw);
  } else if (r.view === 'discover') {
    await renderDiscover(data.videos, data.order, mayDraw);
  } else {
    renderHistory(data.videos, data.order, (extra.subscriptions as Subscriptions | undefined)?.channels ?? []);
  }
}

function renderHistory(
  videos: Record<string, StoredVideo>,
  order: string[],
  subs: Subscriptions['channels'],
): void {
  const q = search.value.trim();
  const list = order
    .map((id) => videos[id])
    .filter((v): v is StoredVideo => !!v)
    .filter((v) => !(hideShorts.checked && v.isShort))
    .filter((v) => matchesQuery(v, q));

  const summary = el('p', { className: 'summary', textContent: `${list.length} of ${order.length} videos.` });

  if (!order.length) {
    main.replaceChildren(
      el('p', {
        className: 'empty',
        textContent: 'No history yet. Press “Sync” while signed in to YouTube in this Firefox.',
      }),
    );
    return;
  }

  main.replaceChildren(
    summary,
    ...datedList(list, !!q, { history: true, isSubscribed: subscriptionCheck(subs) }),
    ...(list.length ? [] : [el('p', { className: 'empty', textContent: 'Nothing matches.' })]),
  );
}

/** A list grouped under day headings (unless searching), with a Show more button. */
function datedList(
  list: StoredVideo[],
  flat: boolean,
  opts: {
    showChannel?: boolean;
    history?: boolean;
    /** Labels the clips from channels you subscribe to. The others get no label, to keep the list calm. */
    isSubscribed?: (v: StoredVideo) => boolean | undefined;
  } = {},
): Node[] {
  const q = flat;
  const ol = el('ol');
  let lastDay: string | undefined;
  for (const v of list.slice(0, shown)) {
    const day = v.watchedDate ? dayHeading(v.watchedDate) : v.dayLabel;
    if (!q && day && day !== lastDay) {
      ol.append(el('h2', { textContent: day }));
      lastDay = day;
    }
    const { isSubscribed, ...rowOpts } = opts;
    ol.append(videoRow(v, { ...rowOpts, subscribed: isSubscribed?.(v) || undefined }));
  }
  const nodes: Node[] = [ol];
  if (list.length > shown) {
    const more = el('button', { className: 'secondary more', textContent: `Show more (${list.length - shown} left)` });
    more.addEventListener('click', () => {
      shown += PAGE_SIZE;
      void render();
    });
    nodes.push(more);
  }
  return nodes;
}

async function updateTags(change: (t: TagState) => TagState): Promise<void> {
  await saveTags(change(await loadTags()));
  await render();
}

/** Makes `target` accept drops of `type`, highlighting while something hovers over it. */
function dropTarget(target: HTMLElement, type: string, onDrop: (value: string) => void): void {
  target.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(type)) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    target.classList.add('drop');
  });
  target.addEventListener('dragleave', (e) => {
    if (!target.contains(e.relatedTarget as Node)) {
      target.classList.remove('drop');
    }
  });
  target.addEventListener('drop', (e) => {
    target.classList.remove('drop');
    const value = e.dataTransfer?.getData(type);
    if (!value) {
      return;
    }
    e.preventDefault();
    onDrop(value);
  });
}

function dragSource(source: HTMLElement, type: string, value: string): void {
  source.draggable = true;
  source.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData(type, value);
    e.dataTransfer?.setData('text/plain', value);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'copy';
    }
    document.body.classList.add(type === TAG_TYPE ? 'dragging-tag' : 'dragging-channel');
  });
  source.addEventListener('dragend', () => document.body.classList.remove('dragging-tag', 'dragging-channel'));
}

/** A tag chip on a channel, with × to take it off. */
function channelTagChip(channel: string, tag: string): HTMLElement {
  const x = el('button', { className: 'chip-x', title: `Remove “${tag}”`, textContent: '×' });
  x.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void updateTags((t) => untagChannel(t, channel, tag));
  });
  return el('span', { className: 'chip', title: tag }, tagLabel(tag), x);
}

/**
 * A text box that suggests your tags as you type. Arrow keys move through the
 * suggestions, Enter or a click picks one, and Enter on text that isn't a tag yet
 * creates it. Escape closes the list.
 */
function tagPicker(
  all: string[],
  exclude: string[],
  onPick: (tag: string) => void,
  placeholder = 'Add a tag…',
): HTMLElement {
  const wrap = el('div', { className: 'picker' });
  const input = el('input', { type: 'text', placeholder, maxLength: 60, autocomplete: 'off' });
  const list = el('ul', { className: 'suggest', hidden: true });
  let options: { tag: string; create: boolean }[] = [];
  let active = 0;

  const draw = () => {
    const typed = input.value.trim();
    const found = suggestTags(all, typed, exclude);
    const exact = all.some((t) => t.toLowerCase() === typed.toLowerCase());
    options = found.map((tag) => ({ tag, create: false }));
    if (typed && !exact) {
      options.push({ tag: typed, create: true });
    }
    active = Math.min(active, Math.max(0, options.length - 1));
    list.replaceChildren(
      ...options.map((o, i) => {
        const li = el('li', { className: i === active ? 'active' : '' });
        if (o.create) {
          li.append('Create “', el('b', { textContent: o.tag }), '”');
        } else {
          const g = o.tag.includes('/') ? o.tag.slice(0, o.tag.indexOf('/')) : '';
          li.append(tagLabel(o.tag));
          if (g) {
            li.append(el('span', { className: 'group', textContent: g }));
          }
        }
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          pick(i);
        });
        return li;
      }),
    );
    list.hidden = !options.length || document.activeElement !== input;
  };
  const pick = (i: number) => {
    const o = options[i];
    if (!o) {
      return;
    }
    input.value = '';
    onPick(o.tag);
  };
  input.addEventListener('input', () => {
    active = 0;
    draw();
  });
  input.addEventListener('focus', draw);
  input.addEventListener('blur', () => (list.hidden = true));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % Math.max(1, options.length);
      draw();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Escape') {
      list.hidden = true;
      input.blur();
    }
  });
  wrap.append(input, list);
  return wrap;
}

async function toggleGroup(key: string): Promise<void> {
  if (collapsedGroups.has(key)) {
    collapsedGroups.delete(key);
  } else {
    collapsedGroups.add(key);
  }
  await browser.storage.local.set({ collapsedTagGroups: [...collapsedGroups] });
  await render();
}

/**
 * The Channels page's tag sidebar: find or create a tag, collapsible groups
 * ("Group/Tag"), counts, and clicking tags to filter. Tags drag onto channels
 * and channels drop onto tags.
 */
function tagSidebar(tags: TagState, channels: string[]): HTMLElement {
  const counts = tagCounts(tags);
  const side = el('aside', { className: 'tag-side' });

  const find = el('input', {
    className: 'tag-find',
    type: 'search',
    placeholder: 'Find a tag',
    value: tagQuery,
    autocomplete: 'off',
  });
  const help = el('p', { className: 'tag-help' });
  find.addEventListener('input', () => {
    tagQuery = find.value;
    applyQuery();
  });
  find.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !find.value.trim()) {
      return;
    }
    // Enter filters by the exact match, or else the first tag shown.
    const typed = find.value.trim().toLowerCase();
    const match = tags.tags.find((t) => t.toLowerCase() === typed) ?? rows.find((r) => !r.row.hidden)?.tag;
    if (match) {
      toggleFilter(match, e.shiftKey);
    }
  });
  side.append(find, help);

  // Clicking a tag switches the filter to it; Shift-click adds it to the filter. × takes one out.
  const toggleFilter = (tag: string, add = false) => {
    if (tag === UNTAGGED || !add) {
      tagFilters = [tag];
    } else if (!tagFilters.includes(tag)) {
      tagFilters = [...tagFilters.filter((t) => t !== UNTAGGED), tag];
    }
    void render();
  };
  const unfilter = (tag: string) => {
    tagFilters = tagFilters.filter((t) => t !== tag);
    void render();
  };

  // Channels you don't subscribe to can have tags too, but aren't on this page.
  const untagged = channels.filter((key) => !tags.channelTags[key]?.length).length;
  const special = el('div', { className: 'tag-special' });
  const allBtn = el(
    'button',
    { className: `tag-row${tagFilters.length ? '' : ' on'}` },
    el('span', { textContent: 'All channels' }),
    el('span', { className: 'count', textContent: String(channels.length) }),
  );
  allBtn.addEventListener('click', () => {
    tagFilters = [];
    void render();
  });
  const untaggedBtn = el(
    'button',
    { className: `tag-row${tagFilters.includes(UNTAGGED) ? ' on' : ''}` },
    el('span', { textContent: 'Untagged' }),
    el('span', { className: 'count', textContent: String(untagged) }),
  );
  untaggedBtn.addEventListener('click', () => toggleFilter(UNTAGGED));
  if (tagFilters.includes(UNTAGGED)) {
    const x = el('span', { className: 'chip-x', title: 'Show all channels', textContent: '×' });
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      unfilter(UNTAGGED);
    });
    untaggedBtn.append(x);
  }
  special.append(allBtn, untaggedBtn);
  side.append(special);

  const active = tagFilters.filter((t) => t !== UNTAGGED);
  if (active.length) {
    const clear = el('a', { href: '#', textContent: 'Clear' });
    clear.addEventListener('click', (e) => {
      e.preventDefault();
      tagFilters = [];
      void render();
    });
    const chips = active.map((t) => {
      const x = el('button', { className: 'chip-x', title: `Stop filtering by “${t}”`, textContent: '×' });
      x.addEventListener('click', () => unfilter(t));
      return el('span', { className: 'chip on', title: t }, tagLabel(t), x);
    });
    side.append(
      el(
        'div',
        { className: 'tag-active' },
        el('span', { textContent: active.length > 1 ? 'Channels with all of:' : 'Channels with:' }),
        ...chips,
        ...(active.length > 1 ? [clear] : []),
      ),
    );
  }

  const rows: { row: HTMLElement; tag: string; section: HTMLElement }[] = [];
  for (const group of groupTags(tags.tags)) {
    const key = group.name?.toLowerCase() ?? '';
    const section = el('div', { className: 'tag-group' });
    const collapsed = collapsedGroups.has(key);
    if (group.name) {
      const total = group.tags.reduce((n, t) => n + (counts.get(t.tag) ?? 0), 0);
      const head = el('button', { className: 'group-head' },
        el('span', { textContent: `${collapsed ? '▸' : '▾'} ${group.name}` }),
        el('span', { className: 'count', textContent: String(total) }));
      head.addEventListener('click', () => void toggleGroup(key));
      section.append(head);
    }
    const body = el('div', { className: 'group-body' });
    body.dataset.collapsed = String(collapsed);
    for (const { tag, label } of group.tags) {
      const n = counts.get(tag) ?? 0;
      const selected = tagFilters.includes(tag);
      const row = el(
        'div',
        {
          className: `tag-row tag${selected ? ' on' : ''}`,
          title: `${tag}. Click to show its channels, ` +
            `Shift-click to add it to the filter, drag onto a channel to tag it.`,
        },
        el('span', { className: 'label', textContent: label }),
        el('span', { className: 'plus', textContent: '+' }),
        el('span', { className: 'count', textContent: String(n) }));
      if (selected) {
        const x = el('button', { className: 'chip-x', title: `Stop filtering by “${tag}”`, textContent: '×' });
        x.addEventListener('click', (e) => {
          e.stopPropagation();
          unfilter(tag);
        });
        row.append(x);
      }
      row.addEventListener('click', (e) => toggleFilter(tag, e.shiftKey));
      dragSource(row, TAG_TYPE, tag);
      dropTarget(row, CHANNEL_TYPE, (channel) => void updateTags((t) => tagChannel(t, channel, tag)));
      body.append(row);
      rows.push({ row, tag, section });
    }
    section.append(body);
    side.append(section);
  }

  // Filters the list in place, so typing doesn't redraw the page.
  const applyQuery = () => {
    const q = tagQuery.trim().toLowerCase();
    const visible = new Set<HTMLElement>();
    for (const { row, tag, section } of rows) {
      const show = !q || tag.toLowerCase().includes(q);
      row.hidden = !show;
      if (show) {
        visible.add(section);
      }
    }
    for (const sec of side.querySelectorAll<HTMLElement>('.tag-group')) {
      sec.hidden = !!q && !visible.has(sec);
      (sec.querySelector('.group-body') as HTMLElement).classList.toggle('force-open', !!q);
    }
    const anyShown = rows.some((r) => !r.row.hidden);
    help.textContent = !tags.tags.length
      ? 'No tags yet. Add one with + on a channel card or on a channel page. ' +
        'Use “Group/Tag”, like “Topic/Science”, to put tags in groups.'
      : q && !anyShown
        ? 'No tag matches. Add new tags with + on a channel.'
        : 'Click a tag to show its channels. Shift-click to add more tags (channels with all of them), ' +
          '× to remove one. Drag a tag onto a channel to tag it.';
  };
  applyQuery();
  return side;
}

function timeAgo(ms: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (mins < 60) {
    return rtf.format(-mins, 'minute');
  }
  if (mins < 48 * 60) {
    return rtf.format(-Math.round(mins / 60), 'hour');
  }
  if (mins < 14 * 1440) {
    return rtf.format(-Math.round(mins / 1440), 'day');
  }
  if (mins < 60 * 1440) {
    return rtf.format(-Math.round(mins / 10080), 'week');
  }
  if (mins < 365 * 1440) {
    return rtf.format(-Math.round(mins / 43200), 'month');
  }
  return rtf.format(-Math.round(mins / 525600), 'year');
}

interface ChannelCard {
  key: string;
  name: string;
  /** Image addresses to try, best first. */
  images: string[];
  watched: number;
  newCount: number;
  lastUploadAt?: number;
  lastUploadTitle?: string;
}

/** How far back a clip counts as a new upload on a channel you only follow on Nebula. */
const NEW_ON_NEBULA_MS = 21 * 24 * 60 * 60 * 1000;

/** How many of these Nebula clips are new uploads: posted after `since`, turned up after your last visit, not seen. */
function countNew(
  clips: NebulaEpisode[],
  videos: Record<string, StoredVideo>,
  since: number,
  visitedAt = 0,
): number {
  return clips.filter(
    (e) =>
      !!e.publishedAt &&
      e.publishedAt >= since &&
      (e.firstSeenAt ?? e.publishedAt) > visitedAt &&
      !isSeen(nebulaOnlyId(e.slug), videos),
  ).length;
}

/** Your subscriptions, with new-upload counts from the subscriptions feed, latest upload first. */
async function subscriptionCards(
  videos: Record<string, StoredVideo>,
  order: string[],
): Promise<ChannelCard[] | undefined> {
  const got = await browser.storage.local.get(['subscriptions', 'subsFeed', 'channelSeenAt']);
  const subs = got.subscriptions as Subscriptions | undefined;
  if (!subs?.channels.length) {
    return undefined;
  }
  const feed = (got.subsFeed as SubsFeed | undefined)?.items ?? [];
  const seenAt = (got.channelSeenAt as Record<string, number> | undefined) ?? {};
  const watchedBy = new Map(summarizeChannels(videos, order).map((c) => [c.key, c.watched]));
  const cacheKeys = subs.channels.map((c) => `channel:${c.channelId}`);
  const caches = await browser.storage.local.get(cacheKeys);
  // The feed goes back a few weeks; older Nebula clips aren't new uploads either.
  const feedStart = Math.min(...feed.map((f) => f.publishedAt).filter((t) => t !== undefined));

  return subs.channels.map((c) => {
    const mine = feed.filter((f) => f.channelId === c.channelId);
    const latest = mine.find((f) => f.publishedAt) ?? mine[0];
    let lastUploadAt = latest?.publishedAt;
    let lastUploadTitle = latest?.title;
    const cache = caches[`channel:${c.channelId}`] as ChannelUploads | undefined;
    const cached = cache?.items[0] ? agoToTime(cache.items[0].publishedText, cache.fetchedAt) : undefined;
    if (cached && (!lastUploadAt || cached > lastUploadAt)) {
      lastUploadAt = cached;
      lastUploadTitle = cache!.items[0].title;
    }
    const onlyHere = nebulaOnly[c.channelId] ?? [];
    if (onlyHere[0]?.publishedAt && onlyHere[0].publishedAt > (lastUploadAt ?? 0)) {
      lastUploadAt = onlyHere[0].publishedAt;
      lastUploadTitle = onlyHere[0].title;
    }
    const newOnNebula = countNew(onlyHere, videos, feedStart, seenAt[c.channelId]);
    const cachedPct = new Map((cache?.items ?? []).map((i) => [i.videoId, i.progressPercent]));
    const newCount = mine.filter(
      (f) =>
        !isSeen(f.videoId, videos, Math.max(f.progressPercent ?? -1, cachedPct.get(f.videoId) ?? -1)) &&
        f.firstSeenAt > (seenAt[c.channelId] ?? 0),
    ).length;
    return {
      key: c.channelId,
      name: c.name,
      images: latest ? thumbSources(latest.thumbnail, latest.videoId) : thumbSources(c.thumbnail, undefined),
      watched: watchedBy.get(c.channelId) ?? 0,
      newCount: newCount + newOnNebula,
      lastUploadAt,
      lastUploadTitle,
    };
  });
}

/** The channels you follow on Nebula, except the ones that are there as a YouTube subscription already. */
async function followCards(
  videos: Record<string, StoredVideo>,
  order: string[],
  subscribed: string[],
): Promise<ChannelCard[]> {
  const shownAlready = new Set(subscribed.map((key) => nebula.channels[key]));
  const mine = follows.filter((c) => !shownAlready.has(c.slug));
  const got = await browser.storage.local.get(['channelSeenAt', ...mine.map((c) => `nebulaEpisodes:${c.slug}`)]);
  const seenAt = (got.channelSeenAt as Record<string, number> | undefined) ?? {};
  const watchedBy = new Map(summarizeChannels(videos, order).map((c) => [c.name, c.watched]));
  return mine.map((c) => {
    const key = nebulaChannelKey(c.slug);
    const clips = (got[`nebulaEpisodes:${c.slug}`] as NebulaEpisodes | undefined)?.items ?? [];
    return {
      key,
      name: c.title,
      images: thumbSources(clips[0]?.thumbnail, undefined),
      watched: watchedBy.get(c.title) ?? 0,
      newCount: countNew(clips, videos, Date.now() - NEW_ON_NEBULA_MS, seenAt[key]),
      lastUploadAt: clips[0]?.publishedAt,
      lastUploadTitle: clips[0]?.title,
    };
  });
}

async function renderChannels(
  videos: Record<string, StoredVideo>,
  order: string[],
  mayDraw: MayDraw,
): Promise<void> {
  const q = search.value.trim().toLowerCase();
  const tags = await loadTags();
  collapsedGroups = new Set(
    ((await browser.storage.local.get('collapsedTagGroups')).collapsedTagGroups as string[] | undefined) ?? [],
  );
  const subscribed = (await subscriptionCards(videos, order)) ?? [];
  const followed = await followCards(videos, order, subscribed.map((c) => c.key));
  if (!mayDraw()) {
    return;
  }
  const all = [...subscribed, ...followed];
  if (!all.length) {
    main.replaceChildren(
      el('p', { className: 'empty', textContent: 'Press “Sync” to load the channels you subscribe to.' }),
    );
    return;
  }
  const channels = sortChannels(all)
    .filter((c) => !onlyNew || c.newCount > 0)
    .filter(
      (c) =>
        !q ||
        c.name.toLowerCase().includes(q) ||
        (tags.channelTags[c.key] ?? []).some((t) => t.toLowerCase().includes(q)),
    )
    .filter((c) => {
      const mine = tags.channelTags[c.key] ?? [];
      if (tagFilters.includes(UNTAGGED)) {
        return !mine.length;
      }
      return tagFilters.every((t) => mine.includes(t));
    });
  const grid = el('div', { className: 'channels' });
  for (const c of channels) {
    const img = el('img', { loading: 'lazy', alt: '', draggable: false });
    loadThumb(img, c.images);
    const name = el('div', { className: 'name', textContent: c.name });
    if (c.newCount) {
      name.append(el('span', { className: 'badge', textContent: `${c.newCount} new` }));
    }
    if (nebulaChannelSlug(c.key)) {
      name.append(nebulaBadge('You follow this channel on Nebula'));
    } else if (nebula.channels[c.key]) {
      name.append(nebulaBadge('This channel is on Nebula'));
    }
    const link = el('a', { href: channelHref(c.key), draggable: false }, img, name);
    const metaText = [
      c.lastUploadAt ? `Last upload ${timeAgo(c.lastUploadAt)}` : 'No recent uploads seen',
      c.watched ? `${c.watched} watched` : undefined,
    ].filter(Boolean).join(' · ');
    const meta = el('div', { className: 'meta', textContent: metaText, title: c.lastUploadTitle ?? '' });
    const mine = tags.channelTags[c.key] ?? [];
    const chips = el('div', { className: 'chips' }, ...mine.map((t) => channelTagChip(c.key, t)));
    const plus = el('button', { className: 'chip add', title: 'Add a tag', textContent: '+' });
    plus.addEventListener('click', () => {
      const picker = tagPicker(tags.tags, mine, (tag) => void updateTags((t) => tagChannel(t, c.key, tag)));
      plus.replaceWith(picker);
      (picker.querySelector('input') as HTMLInputElement).focus();
    });
    chips.append(plus);
    const card = el(
      'div',
      { className: c.newCount ? 'channel has-new' : 'channel', title: 'Drag onto a tag to tag this channel' },
      link,
      starWidget(c.key),
      meta,
      chips,
    );
    dragSource(card, CHANNEL_TYPE, c.key);
    dropTarget(card, TAG_TYPE, (tag) => void updateTags((t) => tagChannel(t, c.key, tag)));
    grid.append(card);
  }
  const withNew = all.filter((c) => c.newCount).length;
  const sortSel = el('select', { className: 'sort' });
  for (const [value, label] of Object.entries(SORT_LABELS)) {
    sortSel.append(el('option', { value, textContent: label, selected: value === channelSort }));
  }
  sortSel.addEventListener('change', () => {
    channelSort = sortSel.value as ChannelSort;
    void saveAndRender({ channelSort });
  });
  const onlyNewInput = el('input', { type: 'checkbox', checked: onlyNew });
  onlyNewInput.addEventListener('change', () => {
    onlyNew = onlyNewInput.checked;
    void saveAndRender({ channelOnlyNew: onlyNew });
  });
  const onlyNewBox = el('label', { className: 'sort-label' }, onlyNewInput, ' Only with new uploads');
  const total = followed.length
    ? `${all.length} channels (${subscribed.length} subscribed on YouTube, ${followed.length} only followed on Nebula)`
    : `${all.length} subscribed channels`;
  const shownText = channels.length === all.length ? total : `${channels.length} of ${total}`;
  main.replaceChildren(
    el('div', { className: 'channels-layout' },
      tagSidebar(tags, all.map((c) => c.key)),
      el('section', {},
        el('div', { className: 'summary-row' },
          el('p', { className: 'summary', textContent: `${shownText}, ${withNew} with new uploads.` }),
          el(
            'div',
            { className: 'view-opts' },
            onlyNewBox,
            el('label', { className: 'sort-label' }, 'Sort by ', sortSel),
          ),
        ),
        grid,
        ...(channels.length
          ? []
          : [
              el('p', {
                className: 'empty',
                textContent: onlyNew && !withNew ? 'No channels have new uploads right now.' : 'No channels match.',
              }),
            ]),
      ),
    ),
  );
}

// ---------- one channel ----------

/** On a channel page: its tags (× removes) and a box that suggests tags as you type. */
function channelTagEditor(channel: string, tags: TagState): HTMLElement {
  const mine = tags.channelTags[channel] ?? [];
  const row = el('div', { className: 'tag-editor' }, el('span', { className: 'label', textContent: 'Tags' }));
  for (const t of mine) {
    row.append(channelTagChip(channel, t));
  }
  const add = async (tag: string) => {
    await updateTags((s) => tagChannel(s, channel, tag));
    document.querySelector<HTMLInputElement>('.tag-editor .picker input')?.focus();
  };
  const picker = tagPicker(tags.tags, mine, (tag) => void add(tag));
  row.append(picker);
  return row;
}

/** The channel's UC id: from the key, or from another video by the same channel name. */
function resolveChannelId(key: string, videos: Record<string, StoredVideo>): string | undefined {
  if (key.startsWith('UC')) {
    return key;
  }
  const name = key.replace(/^name:/, '');
  return Object.values(videos).find((v) => v.channelName === name && v.channelId)?.channelId;
}

async function loadUploads(channelId: string, continuation?: string): Promise<void> {
  if (channelLoading.has(channelId)) {
    return;
  }
  channelLoading.add(channelId);
  channelFailed.add(channelId);
  status.textContent = continuation ? 'Loading older uploads…' : 'Loading this channel’s uploads from YouTube…';
  try {
    await browser.runtime.sendMessage({
      type: 'fetchChannel',
      channelId,
      continuation,
      pages: continuation ? 5 : 4,
    } satisfies Message);
    status.textContent = '';
  } catch (e) {
    status.textContent = `Could not load the channel: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    channelLoading.delete(channelId);
  }
  backgroundRender();
}

/** The Nebula channel a page is about, when it's one you follow there and no YouTube channel is known by that name. */
function followedChannel(key: string, videos: Record<string, StoredVideo>): NebulaChannel | undefined {
  const slug = nebulaChannelSlug(key);
  if (slug) {
    return follows.find((c) => c.slug === slug) ?? { id: '', slug, title: slug };
  }
  // Clips you watched there only have the channel's name.
  return resolveChannelId(key, videos) ? undefined : follows.find((c) => key === `name:${c.title}`);
}

/** Brings an opened channel's Nebula list up to date, once per visit. */
function visitChannel(key: string): void {
  if (visitedThisView === key) {
    return;
  }
  visitedThisView = key;
  void markChannelVisited(key);
  void tell({ type: 'syncNebula', channel: key });
}

/** The page of a channel you follow on Nebula, without a YouTube subscription: all its clips there. */
async function renderNebulaChannel(
  channel: NebulaChannel,
  videos: Record<string, StoredVideo>,
  order: string[],
  mayDraw: MayDraw,
): Promise<void> {
  const q = search.value.trim();
  const key = nebulaChannelKey(channel.slug);
  const listKey = `nebulaEpisodes:${channel.slug}`;
  const list = (await browser.storage.local.get(listKey))[listKey] as NebulaEpisodes | undefined;
  const tagState = await loadTags();
  if (!mayDraw()) {
    return;
  }
  visitChannel(key);
  const items = (list?.items ?? []).map((c) => nebulaVideo(c)).filter((v) => !isNotInterested(v.videoId));
  const unwatched = items.filter((v) => !isSeen(v.videoId, videos));
  const ids = new Set((list?.items ?? []).flatMap((c) => idsOf(nebulaOnlyId(c.slug))));
  const fromHistory = order
    .map((id) => videos[id])
    .filter((v): v is StoredVideo => !!v && (ids.has(v.videoId) || v.channelName === channel.title));

  const head = el(
    'div',
    { className: 'channel-head' },
    el('h2', { className: 'channel-title', textContent: channel.title }, starWidget(key)),
    channelTabs(unwatched.length, items.length, fromHistory.length),
  );
  const links = el('p', { className: 'summary' },
    el('a', { href: '#channels', textContent: '← All channels' }),
    ' · ',
    el('a', {
      href: nebulaChannelUrl(channel.slug), target: '_blank', rel: 'noreferrer', textContent: 'Open on Nebula',
    }),
    ` · ${items.length} clips on Nebula, ${unwatched.length} not watched, ${fromHistory.length} in your history`);
  // The YouTube channel by the same name, if it has come up anywhere.
  const youtubeKey = Object.keys(nebula.channels).find(
    (k) => k.startsWith('UC') && nebula.channels[k] === channel.slug,
  );
  if (youtubeKey) {
    links.append(' · ', el('a', { href: channelHref(youtubeKey), textContent: 'Its YouTube channel' }));
  }
  const empty = list ? undefined : 'This channel’s clips haven’t been read from Nebula yet.';
  const body = channelMode === 'history'
    ? datedList(fromHistory.filter((v) => matchesQuery(v, q)), !!q, { showChannel: false, history: true })
    : uploadList(channelMode === 'unwatched' ? unwatched : items, channel.title, videos, q, [], empty);
  main.replaceChildren(head, channelTagEditor(key, tagState), links, ...body);
}

/** The Not watched, All uploads and Your history buttons of a channel page. */
function channelTabs(unwatched: number, all: number, history: number): HTMLElement {
  const tabs = el('div', { className: 'seg' });
  for (const [mode, label] of [
    ['unwatched', `Not watched (${unwatched})`],
    ['all', `All uploads (${all})`],
    ['history', `Your history (${history})`],
  ] as const) {
    const b = el('button', { className: mode === channelMode ? 'seg-on' : 'secondary', textContent: label });
    b.addEventListener('click', () => {
      channelMode = mode;
      shown = PAGE_SIZE;
      void render();
    });
    tabs.append(b);
  }
  return tabs;
}

/** A channel's clips with their buttons, and one that marks them all. `empty` is what to say if there are none. */
function uploadList(
  uploads: Video[],
  channelName: string,
  videos: Record<string, StoredVideo>,
  q: string,
  unmatched: Video[],
  empty?: string,
): Node[] {
  const list = uploads.filter((v) => matchesQuery(v as StoredVideo, q));
  const body: Node[] = [];
  const ol = el('ol');
  for (const v of list) {
    const row = {
      ...v,
      channelName: v.channelName ?? channelName,
      progressPercent: progressOf(v.videoId, videos, v.progressPercent),
    };
    ol.append(
      videoRow(row, {
        watched: isSeen(v.videoId, videos, v.progressPercent),
        showChannel: false,
        markable: true,
        unmatched,
      }),
    );
  }
  if (channelMode === 'unwatched' && list.length > 1) {
    const all = el('button', { className: 'secondary', textContent: `Mark all ${list.length} as watched` });
    all.addEventListener('click', () => {
      if (confirm(`Mark all ${list.length} videos in this list as watched? You can unmark them under All uploads.`)) {
        void setMarked(list.map((v) => v.videoId), true);
      }
    });
    body.push(el('div', { className: 'mark-all' }, all));
  }
  body.push(ol);
  if (!list.length) {
    const none = channelMode === 'unwatched' ? 'You’ve seen everything loaded so far.' : 'Nothing matches.';
    body.push(el('p', { className: 'empty', textContent: empty ?? none }));
  }
  return body;
}

async function renderChannel(
  key: string,
  videos: Record<string, StoredVideo>,
  order: string[],
  mayDraw: MayDraw,
): Promise<void> {
  if (nebulaChannelSlug(key) && !useNebula.checked) {
    const off = 'This channel is on Nebula, which is turned off in Settings.';
    main.replaceChildren(el('p', { className: 'empty', textContent: off }));
    return;
  }
  const followed = followedChannel(key, videos);
  if (followed) {
    return renderNebulaChannel(followed, videos, order, mayDraw);
  }
  const q = search.value.trim();
  const channelId = resolveChannelId(key, videos);
  const fromHistory = order
    .map((id) => videos[id])
    .filter(
      (v): v is StoredVideo =>
        !!v &&
        (channelKey(v) === key ||
          (!!channelId && (v.channelId ?? idByName.get(v.channelName ?? '')) === channelId) ||
          `name:${v.channelName}` === key),
    );
  const cacheKey = `channel:${channelId}`;
  const uploads = channelId
    ? ((await browser.storage.local.get(cacheKey))[cacheKey] as ChannelUploads | undefined)
    : undefined;
  if (!mayDraw()) {
    return;
  }
  const name = uploads?.channelName ?? fromHistory[0]?.channelName ?? key.replace(/^name:/, '');

  if (
    channelId &&
    !channelLoading.has(channelId) &&
    !channelFailed.has(channelId) &&
    (!uploads || uploads.v !== 2 || Date.now() - uploads.fetchedAt > CHANNEL_CACHE_MS)
  ) {
    void loadUploads(channelId);
  }

  const feedItems = channelId
    ? (((await browser.storage.local.get('subsFeed')).subsFeed as SubsFeed | undefined)?.items ?? []).filter(
        (f) => f.channelId === channelId,
      )
    : [];
  if (!mayDraw()) {
    return;
  }
  const inCache = new Set(uploads?.items.map((i) => i.videoId));
  const uploaded: Video[] = [
    ...feedItems.filter((f) => !inCache.has(f.videoId)),
    ...(uploads?.items ?? []).map((i) => ({ ...i, publishedAt: agoToTime(i.publishedText, uploads!.fetchedAt) })),
  ].filter((v) => !isNotInterested(v.videoId));
  const onlyHere = channelId
    ? (nebulaOnly[channelId] ?? [])
      .map((c) => nebulaVideo(c, channelId))
      .filter((v) => !isNotInterested(v.videoId))
    : [];
  const items = mergeByDate(uploaded, onlyHere);
  const unmatched = nebula.channels[channelId ?? key]
    ? uploaded.filter((v) => !v.isShort && !nebula.clips[v.videoId])
    : [];
  if (channelId) {
    visitChannel(channelId);
  }
  const unwatched = items.filter((v) => !isSeen(v.videoId, videos, v.progressPercent));
  const tagState = await loadTags();
  const tagKey = channelId ?? key;
  const head = el(
    'div',
    { className: 'channel-head' },
    el('h2', { className: 'channel-title', textContent: name }, ...(channelId ? [starWidget(channelId)] : [])),
  );
  const links = el('p', { className: 'summary' }, el('a', { href: '#channels', textContent: '← All channels' }));
  if (channelId) {
    links.append(
      ' · ',
      el('a', {
        href: `https://www.youtube.com/channel/${channelId}/videos`,
        target: '_blank',
        rel: 'noreferrer',
        textContent: 'Open on YouTube',
      }),
    );
    const refresh = el('a', { href: '#', textContent: 'Refresh uploads' });
    refresh.addEventListener('click', (e) => {
      e.preventDefault();
      void loadUploads(channelId);
    });
    links.append(' · ', refresh);
  }
  if (uploads) {
    links.append(
      ` · ${items.length} uploads loaded, ${unwatched.length} not watched, ${fromHistory.length} in your history`,
    );
  }

  const nebulaRow = await nebulaLine(channelId ?? key, uploaded, onlyHere.length);
  if (!mayDraw()) {
    return;
  }

  head.append(channelTabs(unwatched.length, items.length, fromHistory.length));

  const body: Node[] = [];
  if (channelMode === 'history') {
    body.push(...datedList(fromHistory.filter((v) => matchesQuery(v, q)), !!q, { showChannel: false, history: true }));
  } else if (!channelId) {
    body.push(
      el('p', {
        className: 'empty',
        textContent: 'YouTube didn’t give this channel’s id in your history, so its uploads can’t be loaded yet.',
      }),
    );
  } else if (!uploads && !items.length) {
    body.push(
      el('p', {
        className: 'empty',
        textContent: channelLoading.has(channelId)
          ? 'Loading uploads…'
          : 'No uploads loaded. Press “Refresh uploads” to try again.',
      }),
    );
  } else {
    body.push(...uploadList(channelMode === 'unwatched' ? unwatched : items, name, videos, q, unmatched));
    if (uploads?.continuation) {
      const older = el('button', {
        className: 'secondary more',
        textContent: channelLoading.has(channelId) ? 'Loading…' : 'Load older uploads',
      });
      older.disabled = channelLoading.has(channelId);
      older.addEventListener('click', () => void loadUploads(channelId, uploads.continuation));
      body.push(older);
    }
  }
  main.replaceChildren(head, channelTagEditor(tagKey, tagState), links, ...(nebulaRow ? [nebulaRow] : []), ...body);
}

/** On a channel page: its Nebula channel, with ways to correct a wrong or missing match. */
async function nebulaLine(key: string, uploaded: Video[], only: number): Promise<HTMLElement | undefined> {
  if (!useNebula.checked) {
    return undefined;
  }
  const got = await browser.storage.local.get(['nebula', 'nebulaOverrides']);
  const all = (got.nebula as NebulaDirectory | undefined)?.channels;
  if (!all?.length) {
    return undefined;
  }
  const overrides = (got.nebulaOverrides as NebulaOverrides | undefined) ?? {};
  const setMatch = async (slug: string | null) => {
    status.textContent = slug ? 'Looking for this channel’s clips on Nebula…' : '';
    // The background script sees this change, reads the channel's clips and matches again.
    await browser.storage.local.set({ nebulaOverrides: { ...overrides, [key]: slug } });
    if (slug) {
      void tell({ type: 'syncNebula', channel: key });
    }
  };
  const slug = nebula.channels[key];
  const line = el('p', { className: 'summary' });
  if (slug) {
    const n = uploaded.filter((v) => nebula.clips[v.videoId]).length;
    const wrong = el('a', { href: '#', textContent: 'Not the same channel' });
    wrong.addEventListener('click', (e) => {
      e.preventDefault();
      void setMatch(null);
    });
    line.append(
      'On Nebula as ',
      el('a', {
        href: nebulaChannelUrl(slug),
        target: '_blank',
        rel: 'noreferrer',
        textContent: all.find((c) => c.slug === slug)?.title ?? slug,
      }),
      uploaded.length ? `, with ${n} of these ${uploaded.length} YouTube uploads found there` : '',
      only ? ` and ${only} ${only === 1 ? 'clip' : 'clips'} only on Nebula · ` : ' · ',
      wrong,
    );
    return line;
  }
  const pick = el('a', { href: '#', textContent: 'Set its Nebula channel' });
  pick.addEventListener('click', (e) => {
    e.preventDefault();
    const list = el('datalist', { id: 'nebulaChannels' }, ...all.map((c) => el('option', { value: c.title })));
    const input = el('input', {
      type: 'text',
      className: 'tag-find nebula-pick',
      placeholder: 'Nebula channel name',
      autocomplete: 'off',
    });
    input.setAttribute('list', 'nebulaChannels');
    input.addEventListener('change', () => {
      const hit = all.find((c) => c.title.toLowerCase() === input.value.trim().toLowerCase());
      if (!hit) {
        status.textContent = 'Pick one of the names in the list.';
        return;
      }
      input.blur();
      void setMatch(hit.slug);
    });
    line.replaceChildren('Nebula channel: ', input, list);
    input.focus();
  });
  line.append('Not found on Nebula · ', pick);
  return line;
}

// ---------- discover ----------

type DiscoverTab = 'hits' | 'related';
let discoverTab: DiscoverTab = 'hits';
let discoverBusy = false;
/** Related tab: only suggestions from channels you neither follow nor have watched. */
let onlyNewChannels = false;
type DiscoverSort = 'date' | 'score' | 'views';
const DISCOVER_SORTS: Record<DiscoverSort, string> = { date: 'Upload date', score: 'Best match', views: 'Views' };
let discoverSort: DiscoverSort = 'date';

/** Sorts suggestions by the chosen order; ties (and unknown dates) fall back to best match. */
function sortSuggestions<T>(list: T[], get: (x: T) => { publishedAt?: number; views?: number; score: number }): T[] {
  const key = (x: T): number => {
    const g = get(x);
    return discoverSort === 'date' ? g.publishedAt ?? 0 : discoverSort === 'views' ? g.views ?? 0 : g.score;
  };
  return [...list].sort((a, b) => key(b) - key(a) || get(b).score - get(a).score);
}

function discoverSortSelect(): HTMLElement {
  const sel = el('select', { className: 'sort' });
  for (const [value, label] of Object.entries(DISCOVER_SORTS)) {
    sel.append(el('option', { value, textContent: label, selected: value === discoverSort }));
  }
  sel.addEventListener('change', () => void saveAndRender({ discoverSort: sel.value }));
  return el('label', { className: 'sort-label' }, 'Sort by ', sel);
}
const DISCOVER_LIMIT = 100;
const SCAN_MAX_CHANNELS = 40;
const SCAN_PAGES = 3;

function channelOf(v: Pick<StoredVideo, 'channelId' | 'channelName'>): string | undefined {
  return v.channelId ?? (v.channelName ? idByName.get(v.channelName) : undefined) ?? channelKey(v);
}

function compact(n: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

async function renderDiscover(
  videos: Record<string, StoredVideo>,
  order: string[],
  mayDraw: MayDraw,
): Promise<void> {
  const q = search.value.trim();
  const got = await browser.storage.local.get(null);
  if (!mayDraw()) {
    return;
  }
  discoverTab = (got.discoverTab as DiscoverTab | undefined) ?? 'hits';
  onlyNewChannels = !!got.discoverOnlyNewChannels;
  discoverSort = (got.discoverSort as DiscoverSort | undefined) ?? 'date';
  const subs = (got.subscriptions as Subscriptions | undefined)?.channels ?? [];
  const isSubscribed = subscriptionCheck(subs);
  // Clips you marked Not interested don't count as signals for what you like.
  const signals = Object.fromEntries(Object.entries(videos).filter(([id]) => !isNotInterested(id)));
  const liked = (likes?.order ?? []).map((id) => likes!.videos[id]).filter((v) => v && !isNotInterested(v.videoId));
  const tastes = channelTastes(signals, ratings, channelOf, liked);
  const seen = (v: { videoId: string; progressPercent?: number }) => isSeen(v.videoId, videos, v.progressPercent);

  const tabs = el('div', { className: 'seg' });
  for (const [tab, label] of [
    ['hits', 'Missed hits from your channels'],
    ['related', 'Like what you liked or finished'],
  ] as const) {
    const b = el('button', { className: tab === discoverTab ? 'seg-on' : 'secondary', textContent: label });
    b.addEventListener('click', () => void saveAndRender({ discoverTab: tab }));
    tabs.append(b);
  }
  const head = el(
    'div',
    { className: 'channel-head' },
    el('h2', { className: 'channel-title', textContent: 'Discover' }),
    tabs,
  );
  const body: Node[] = [];

  if (discoverTab === 'hits') {
    // Every channel whose uploads are cached, plus what the subscriptions feed holds.
    const feed = (got.subsFeed as SubsFeed | undefined)?.items ?? [];
    const byChannel = new Map<string, { key: string; name?: string; uploads: Upload[]; fetchedAt?: number }>();
    for (const [k, val] of Object.entries(got)) {
      if (!k.startsWith('channel:')) {
        continue;
      }
      const c = val as ChannelUploads;
      byChannel.set(c.channelId, {
        key: c.channelId,
        name: c.channelName,
        fetchedAt: c.fetchedAt,
        uploads: c.items.map((i) => ({
          ...i,
          channelId: i.channelId ?? c.channelId,
          channelName: i.channelName ?? c.channelName,
          publishedAt: agoToTime(i.publishedText, c.fetchedAt),
        })),
      });
    }
    for (const f of feed) {
      if (!f.channelId) {
        continue;
      }
      const c = byChannel.get(f.channelId) ?? { key: f.channelId, name: f.channelName, uploads: [] };
      if (!c.uploads.some((u) => u.videoId === f.videoId)) {
        c.uploads.push(f);
      }
      byChannel.set(f.channelId, c);
    }
    // Channels to read: the ones you rated 3+ first, then the ones you watch most. Skip fresh caches.
    const candidates = new Set<string>([
      ...subs.map((c) => c.channelId),
      ...Object.keys(ratings).filter((k) => k.startsWith('UC')),
    ]);
    const toScan = [...candidates]
      .filter((id) => (ratings[id] ?? 3) >= 3)
      .sort(
        (a, b) =>
          (ratings[b] ?? 0) - (ratings[a] ?? 0) || (tastes.get(b)?.watched ?? 0) - (tastes.get(a)?.watched ?? 0),
      )
      .slice(0, SCAN_MAX_CHANNELS)
      .filter((id) => {
        const c = byChannel.get(id);
        return !c?.fetchedAt || Date.now() - c.fetchedAt > CHANNEL_CACHE_MS;
      });
    const scan = el('button', {
      textContent: discoverBusy
        ? 'Working…'
        : toScan.length
          ? `Read uploads of ${toScan.length} channels`
          : 'All your top channels are up to date',
    });
    scan.disabled = discoverBusy || !toScan.length;
    scan.addEventListener('click', () => {
      discoverBusy = true;
      status.textContent = 'Starting…';
      void browser.runtime.sendMessage({
        type: 'scanChannels',
        channelIds: toScan,
        pages: SCAN_PAGES,
      } satisfies Message);
      void render();
    });
    const hits = sortSuggestions(
      missedHits([...byChannel.values()], seen, tastes, Date.now()).filter((h) =>
        matchesQuery(h.video as StoredVideo, q),
      ),
      (h) => ({ publishedAt: h.video.publishedAt, views: h.views, score: h.score }),
    );
    body.push(
      el('p', {
        className: 'summary',
        textContent:
          `Unwatched uploads with at least 1.5× the views their channel usually gets ` +
          `(new uploads are compared with how far a typical video has got at that age). ` +
          `Channels you rated higher, and whose videos you tend to finish, rank higher. ` +
          `Looking at ${byChannel.size} channels with loaded uploads.`,
      }),
      el('div', { className: 'mark-all' }, scan, ' ', discoverSortSelect()),
    );
    const ol = el('ol');
    for (const h of hits.slice(0, DISCOVER_LIMIT)) {
      const t = tastes.get(h.channelKey);
      const why = [`${h.ratio.toFixed(1)}× its usual views (${compact(h.views)} vs. ~${compact(h.typical)})`];
      if (t?.rating) {
        why.push(`you rated the channel ${'★'.repeat(t.rating)}`);
      }
      if (t?.liked) {
        why.push(`you liked ${t.liked} of its videos`);
      }
      if (t?.finishRate !== undefined) {
        why.push(`you finish ${Math.round(t.finishRate * 100)}% of its videos`);
      }
      const name = h.video.channelName ?? byChannel.get(h.channelKey)?.name;
      ol.append(
        videoRow(
          {
            ...h.video,
            channelName: name,
            channelId: h.channelKey,
            progressPercent: progressOf(h.video.videoId, videos, h.video.progressPercent),
          },
          {
            markable: true,
            why: why.join(' · '),
            subscribed: isSubscribed({ channelId: h.channelKey, channelName: name }),
          },
        ),
      );
    }
    body.push(ol);
    if (!hits.length) {
      body.push(
        el('p', {
          className: 'empty',
          textContent: byChannel.size
            ? 'No missed hits in the uploads loaded so far. Read more channels above.'
            : 'No channel uploads loaded yet. Press the button above.',
        }),
      );
    }
  } else {
    const stored = got.discoverRelated as StoredRelated | undefined;
    const seeds = pickSeeds(
      signals,
      order.filter((id) => !nebulaOnlySlug(id)),
      tastes,
      channelOf,
      15,
      liked,
    );
    const find = el('button', {
      textContent: discoverBusy ? 'Working…' : `Find videos like ${seeds.length} you liked or finished`,
    });
    find.disabled = discoverBusy || !seeds.length;
    find.addEventListener('click', () => {
      discoverBusy = true;
      status.textContent = 'Starting…';
      void browser.runtime.sendMessage({
        type: 'findRelated',
        seeds: seeds.map((v) => ({
          videoId: v.videoId,
          title: v.title,
          channelKey: channelOf(v),
          liked: !!likes?.videos[v.videoId],
        })),
      } satisfies Message);
      void render();
    });
    const onlyNewInput = el('input', { type: 'checkbox', checked: onlyNewChannels });
    onlyNewInput.addEventListener(
      'change',
      () => void saveAndRender({ discoverOnlyNewChannels: onlyNewInput.checked }),
    );
    const known = new Set<string>([
      ...subs.map((c) => c.channelId),
      ...[...tastes.keys()].filter((k) => tastes.get(k)!.watched > 0),
    ]);
    const picks = sortSuggestions(
      stored
        ? rankRelated(stored.sets, seen, tastes, known).filter(
            (p) => (!onlyNewChannels || p.newChannel) && matchesQuery(p.video as StoredVideo, q),
          )
        : [],
      (p) => ({
        publishedAt: agoToTime(p.video.publishedText, stored!.fetchedAt),
        views: parseViews(p.video.viewCountText),
        score: p.score,
      }),
    );
    body.push(
      el('p', {
        className: 'summary',
        textContent:
          `Takes videos you liked on YouTube and recent ones you watched to the end ` +
          `(likes count most, then channels you rated highly, at most two per channel), ` +
          `reads what YouTube suggests next to each, and ranks what comes up next to several of them. ` +
          `Nothing is played, so this doesn't touch your history.` +
          `${stored ? ` Last read ${timeAgo(stored.fetchedAt)} from ${stored.sets.length} videos.` : ''}`,
      }),
      el(
        'div',
        { className: 'mark-all' },
        find,
        ' ',
        el('label', { className: 'sort-label' }, onlyNewInput, ' Only channels new to you'),
        ' ',
        discoverSortSelect(),
      ),
    );
    const ol = el('ol');
    for (const p of picks.slice(0, DISCOVER_LIMIT)) {
      const n = p.because.length;
      const why =
        `${n > 1 ? `Suggested next to ${n} videos you liked or finished` : 'Suggested next to'}: ` +
        `${p.because.slice(0, 3).join(' · ')}${n > 3 ? ' …' : ''}${p.newChannel ? ' · New channel to you' : ''}`;
      ol.append(
        videoRow(
          {
            ...p.video,
            publishedAt: agoToTime(p.video.publishedText, stored!.fetchedAt),
            progressPercent: progressOf(p.video.videoId, videos, p.video.progressPercent),
          },
          { markable: true, why, subscribed: isSubscribed(p.video) },
        ),
      );
    }
    body.push(ol);
    if (!seeds.length) {
      body.push(
        el('p', {
          className: 'empty',
          textContent: 'No finished videos in your history yet. Sync first, or watch something to the end.',
        }),
      );
    } else if (!stored) {
      body.push(el('p', { className: 'empty', textContent: 'Press the button above to read YouTube’s suggestions.' }));
    } else if (!picks.length) {
      body.push(el('p', { className: 'empty', textContent: 'Nothing left that you haven’t seen.' }));
    }
  }
  main.replaceChildren(head, ...body);
}

// ---------- settings ----------

/** A backup you've picked, waiting for your OK to replace what's stored. */
let pendingRestore: Backup | undefined;

const backupPicker = el('input', { type: 'file', accept: '.json,application/json' });
async function pickBackup(): Promise<void> {
  const file = backupPicker.files?.[0];
  // So picking the same file again counts as a change.
  backupPicker.value = '';
  if (!file) {
    return;
  }
  pendingRestore = undefined;
  status.textContent = '';
  try {
    pendingRestore = parseBackup(await file.text());
  } catch (e) {
    status.textContent = `Nothing was restored from ${file.name}. ${e instanceof Error ? e.message : String(e)}`;
  }
  await render();
}
backupPicker.addEventListener('change', () => void pickBackup());

async function saveBackup(): Promise<void> {
  const now = Date.now();
  const backup = makeBackup(await browser.storage.local.get(null), browser.runtime.getManifest().version, now);
  const json = JSON.stringify(backup);
  try {
    // Find out now, not on the day you need it.
    parseBackup(json);
  } catch (e) {
    status.textContent = `No backup was saved, because it couldn’t be restored later. ` +
      `${e instanceof Error ? e.message : String(e)}`;
    return;
  }
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const name = backupFileName(now);
  el('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  status.textContent = `Firefox is saving ${name}: ${describeData(backup.data)}.`;
}

/** Replaces everything stored, then offers to put back what was there. */
async function restore(data: Stored, done: string, undoable: boolean): Promise<void> {
  pendingRestore = undefined;
  let before: Stored;
  try {
    before = (await browser.runtime.sendMessage({ type: 'restore', data } satisfies Message)) as Stored;
  } catch (e) {
    status.textContent = `The restore failed: ${e instanceof Error ? e.message : String(e)}`;
    await render();
    return;
  }
  await showSettings();
  await render();
  void checkNebula();
  if (!undoable) {
    status.textContent = done;
    return;
  }
  const undo = el('a', { href: '#', textContent: 'Undo' });
  undo.addEventListener('click', (e) => {
    e.preventDefault();
    void restore(before, 'Your data is back to how it was before the restore.', false);
  });
  status.replaceChildren(`${done} `, undo);
}

async function renderSettings(mayDraw: MayDraw): Promise<void> {
  const button = (textContent: string, className: string, onClick: () => void) => {
    const b = el('button', { textContent, className });
    b.addEventListener('click', onClick);
    return b;
  };
  const backup: Node[] = [
    el('p', {
      className: 'hint',
      textContent:
        'A backup holds everything Tubarium has saved: your history, ratings, tags, marked clips and settings. ' +
        'Keep the file private, since it lists what you’ve watched.',
    }),
  ];
  const picked = pendingRestore;
  if (picked) {
    const when = new Date(picked.savedAt).toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const current = await browser.storage.local.get(null);
    if (!mayDraw()) {
      return;
    }
    backup.push(
      el(
        'div',
        { className: 'confirm' },
        el('p', {}, el('strong', { textContent: 'Replace what Tubarium has now with this backup?' })),
        el('p', { textContent: `Backup from ${when}: ${describeData(picked.data)}.` }),
        el('p', { textContent: `Now: ${describeData(current)}.` }),
        el(
          'div',
          { className: 'row' },
          button(
            'Replace with backup',
            '',
            () =>
              void restore(
                picked.data,
                `Restored the backup from ${when}. Press Sync to add what you’ve watched since.`,
                true,
              ),
          ),
          button('Cancel', 'secondary', () => {
            pendingRestore = undefined;
            void render();
          }),
        ),
      ),
    );
  } else {
    backup.push(el('div', { className: 'row' },
      button('Save backup to file', '', () => void saveBackup()),
      button('Restore from file…', 'secondary', () => backupPicker.click())));
  }
  main.replaceChildren(
    el('section', { className: 'setting' },
      el('h2', { textContent: 'Nebula' }),
      el('label', {}, useNebula, ' Use Nebula'),
      el('p', {
        className: 'hint',
        textContent: 'Show which clips are on Nebula, the ones that are only there, the channels you follow there, ' +
          'and what you’ve watched there. When this is off, Tubarium asks Nebula nothing.',
      }),
      ...(useNebula.checked
        ? [el('div', { className: 'sub-setting' },
          el('label', {}, preferNebula, ' Prefer Nebula'),
          el('p', {
            className: 'hint',
            textContent: 'Open clips on Nebula when they’re there, otherwise on YouTube.',
          }))]
        : [])),
    el('section', { className: 'setting' }, el('h2', { textContent: 'Backup' }), ...backup));
}

// ---------- updates that arrive on their own ----------

// Sync progress and channel loads redraw the page. While you're typing in a box
// on the page or dragging something, that redraw waits until you're done, so it
// can't throw away what you were doing.
let renderPending = false;

function isBusy(): boolean {
  const a = document.activeElement;
  const typing =
    (a instanceof HTMLInputElement && main.contains(a) && a.type !== 'checkbox') ||
    (a instanceof HTMLSelectElement && a.classList.contains('same-clip'));
  const dragging =
    document.body.classList.contains('dragging-tag') || document.body.classList.contains('dragging-channel');
  return typing || dragging;
}

function backgroundRender(): void {
  if (isBusy()) {
    renderPending = true;
  } else {
    void render();
  }
}

function flushPendingRender(): void {
  // Wait a moment: focus may be moving to another box, or a click may be about to redraw anyway.
  setTimeout(() => {
    if (renderPending && !isBusy()) {
      renderPending = false;
      void render();
    }
  }, 300);
}
main.addEventListener('focusout', flushPendingRender);

// While Shift is held, hovering a tag shows + (Shift-click adds it to the filter).
const setShift = (on: boolean) => document.body.classList.toggle('shift-held', on);
window.addEventListener('keydown', (e) => e.key === 'Shift' && setShift(true));
window.addEventListener('keyup', (e) => e.key === 'Shift' && setShift(false));
window.addEventListener('mousemove', (e) => setShift(e.shiftKey));
window.addEventListener('blur', () => setShift(false));
document.addEventListener('dragend', flushPendingRender);

// ---------- loading indicator ----------

/** What the background script says it's loading. */
let busy: BusyTask[] = [];
let busyTimer: number | undefined;

/** Shows the moving bar and the label for as long as anything is being loaded. */
function showBusy(tasks: BusyTask[]): void {
  const had = (id: string) => busy.some((t) => t.id === id);
  const has = (id: string) => tasks.some((t) => t.id === id);
  // A page opened or reloaded in the middle of the work locks the same buttons as the page that started it.
  if (has('sync')) {
    syncBtn.disabled = fullBtn.disabled = true;
  } else if (had('sync')) {
    syncBtn.disabled = fullBtn.disabled = !grantBtn.hidden;
  }
  const discoverChanged = has('discover') !== had('discover');
  if (discoverChanged) {
    discoverBusy = has('discover');
  }
  busy = tasks;

  document.body.classList.toggle('loading', tasks.length > 0);
  // The last label stays while the indicator fades out.
  if (tasks.length) {
    $('busyText').textContent = tasks[0].label + (tasks.length > 1 ? ` (+${tasks.length - 1} more)` : '');
  }
  $('busyLabel').title = tasks.map((t) => t.label).join('\n');

  clearTimeout(busyTimer);
  if (tasks.length) {
    busyTimer = window.setTimeout(() => showBusy([]), BUSY_STALE_MS);
  }
  if (discoverChanged && route().view === 'discover') {
    backgroundRender();
  }
}

// ---------- sync ----------

async function checkPermission(): Promise<boolean> {
  const ok = await browser.permissions.contains(YT);
  grantBtn.hidden = ok;
  syncBtn.disabled = fullBtn.disabled = !ok;
  if (!ok) {
    status.textContent = 'Firefox needs your OK before the extension can read youtube.com.';
  }
  return ok;
}

/** Nebula is optional: turned off or without access, everything simply opens on YouTube. */
async function checkNebula(): Promise<void> {
  const ok = await browser.permissions.contains(NEBULA);
  grantNebulaBtn.hidden = ok || !useNebula.checked;
  if (ok && useNebula.checked) {
    void tell({ type: 'syncNebula' });
  }
}

async function grantNebula(): Promise<void> {
  await browser.permissions.request(NEBULA);
  await checkNebula();
}
grantNebulaBtn.addEventListener('click', () => void grantNebula());

// New matches arrive from the background script.
browser.storage.onChanged.addListener((changes, area) => {
  const followedList = (k: string) => follows.some((c) => k === `nebulaEpisodes:${c.slug}`);
  if (
    area !== 'local' ||
    !(changes.nebulaMatches || changes.nebulaOnly || changes.nebulaFollows || Object.keys(changes).some(followedList))
  ) {
    return;
  }
  if (status.textContent?.startsWith('Looking for this channel’s clips')) {
    status.textContent = '';
  }
  backgroundRender();
});

async function grantYouTube(): Promise<void> {
  await browser.permissions.request(YT);
  if (await checkPermission()) {
    status.textContent = '';
  }
}
grantBtn.addEventListener('click', () => void grantYouTube());

function startSync(full: boolean): void {
  syncBtn.disabled = fullBtn.disabled = true;
  status.textContent = 'Starting sync…';
  void browser.runtime.sendMessage({ type: 'startSync', full } satisfies Message);
}
syncBtn.addEventListener('click', () => startSync(false));
fullBtn.addEventListener('click', () => startSync(true));

browser.runtime.onMessage.addListener((raw: unknown) => {
  const msg = raw as Message;
  if (msg.type === 'busy') {
    showBusy(msg.tasks);
  }
  if (msg.type === 'progress') {
    showProgress(msg.progress);
  }
  if (msg.type === 'nebulaStatus') {
    status.textContent = [lastSyncText, msg.text].filter(Boolean).join(' ');
    backgroundRender();
  }
  if (msg.type === 'discoverProgress') {
    status.textContent = msg.text;
    if (msg.done) {
      discoverBusy = false;
      backgroundRender();
    }
  }
});

/** How the last YouTube sync went, kept in front of what Nebula reports after it. */
let lastSyncText = '';

function showProgress(p: SyncProgress): void {
  const counts = `${p.pages} pages read, ${p.found} videos found, ${p.added} new`;
  if (p.state === 'running') {
    status.textContent = p.message ?? `Syncing… ${counts}`;
  } else if (p.state === 'done') {
    status.textContent =
      p.message ??
      `Synced ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}: ` +
      `${p.added} new videos in your history.`;
  } else {
    status.textContent = `Sync failed: ${p.message ?? 'unknown error'} (${counts})`;
  }
  lastSyncText = p.state === 'done' ? (status.textContent ?? '') : '';
  if (p.state !== 'running') {
    syncBtn.disabled = fullBtn.disabled = false;
  }
  backgroundRender();
}

// ---------- wiring ----------

let searchTimer: number | undefined;
search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    shown = PAGE_SIZE;
    void render();
  }, 150);
});
hideShorts.addEventListener('change', () => {
  void saveSettings();
  void render();
});
preferNebula.addEventListener('change', () => {
  void saveSettings();
  void render();
});
async function switchNebula(): Promise<void> {
  // Saved first: the background script looks at the setting before it asks Nebula anything.
  await saveSettings();
  await render();
  await checkNebula();
}
useNebula.addEventListener('change', () => void switchNebula());

function saveSettings(): Promise<void> {
  const settings: Settings = {
    hideShorts: hideShorts.checked,
    useNebula: useNebula.checked,
    preferNebula: preferNebula.checked,
  };
  return browser.storage.local.set({ settings });
}
async function showSettings(): Promise<void> {
  const settings = await loadSettings();
  hideShorts.checked = settings.hideShorts;
  useNebula.checked = settings.useNebula;
  preferNebula.checked = settings.preferNebula;
}
// Each page (History, Channels, one channel) remembers its search, tag filter, tab,
// how far you scrolled and how many rows were shown, so Back returns you to where you were.
// Kept for this browser tab's session.
interface ViewState {
  search: string;
  tagFilters?: string[];
  tagQuery?: string;
  channelMode: ChannelMode;
  shown: number;
  scrollY: number;
}
const VIEW_STATE_KEY = 'betterYoutubeViews';
const session: Storage | undefined = (() => {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
})();
const viewStates = JSON.parse(session?.getItem(VIEW_STATE_KEY) ?? '{}') as Record<string, ViewState>;
let currentHash = location.hash || '#history';

function saveViewState(hash: string): void {
  viewStates[hash] = { search: search.value, tagFilters, tagQuery, channelMode, shown, scrollY: window.scrollY };
  session?.setItem(VIEW_STATE_KEY, JSON.stringify(viewStates));
}

function restoreViewState(hash: string): number {
  const v = viewStates[hash];
  search.value = v?.search ?? '';
  tagFilters = v?.tagFilters ?? [];
  tagQuery = v?.tagQuery ?? '';
  channelMode = v?.channelMode ?? 'unwatched';
  shown = v?.shown ?? PAGE_SIZE;
  return v?.scrollY ?? 0;
}

async function changeView(): Promise<void> {
  saveViewState(currentHash);
  currentHash = location.hash || '#history';
  channelFailed.clear();
  visitedThisView = undefined;
  const y = restoreViewState(currentHash);
  const hash = currentHash;
  await render();
  // Unless you've gone on to another page meanwhile.
  if (currentHash === hash) {
    window.scrollTo(0, y);
  }
}
window.addEventListener('hashchange', () => void changeView());
// Also keep the state when the page is closed or reloaded.
window.addEventListener('pagehide', () => saveViewState(currentHash));

/** Shows what the background script was already doing when this page opened. */
async function readBusy(): Promise<void> {
  try {
    const tasks = (await browser.runtime.sendMessage({ type: 'getBusy' } satisfies Message)) as BusyTask[] | undefined;
    showBusy(tasks ?? []);
  } catch {
    // The background script isn't up yet; it reports by itself once it's busy.
  }
}

async function init(): Promise<void> {
  $('version').textContent = `v${browser.runtime.getManifest().version}`;
  await showSettings();
  const { lastSyncAt } = await browser.storage.local.get('lastSyncAt');
  void readBusy();
  const y = restoreViewState(currentHash);
  await render();
  window.scrollTo(0, y);
  void checkNebula();
  if ((await checkPermission()) && Date.now() - ((lastSyncAt as number | undefined) ?? 0) > AUTO_SYNC_AFTER_MS) {
    startSync(false);
  }
}
void init();
