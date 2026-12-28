// Pure parsing helpers for YouTube's history page data. No browser APIs here,
// so this file can be unit-tested in Node.

export interface HistoryItem {
  videoId: string;
  title: string;
  channelName?: string;
  channelId?: string;
  duration?: string;
  viewCountText?: string;
  /** How far you got (0–100), from YouTube's red resume bar on the thumbnail. */
  progressPercent?: number;
  /** "2 hours ago" and the like, on channel and feed pages. */
  publishedText?: string;
  thumbnail?: string;
  isShort: boolean;
  /** The day header the item was listed under, as YouTube wrote it ("Today", "Monday", "3 Dec"). */
  dayLabel?: string;
}

export interface ParsedPage {
  items: HistoryItem[];
  continuation?: string;
  /** Day label in effect at the end of the page, to carry into the next page. */
  lastDayLabel?: string;
}

/** The settings YouTube puts on each page (ytcfg), as far as they're used here. */
export interface Ytcfg {
  LOGGED_IN?: boolean;
  SESSION_INDEX?: string | number;
  DELEGATED_SESSION_ID?: string;
  VISITOR_DATA?: string;
  INNERTUBE_API_KEY?: string;
  INNERTUBE_CLIENT_VERSION?: string;
  INNERTUBE_CONTEXT_CLIENT_NAME?: string | number;
  INNERTUBE_CONTEXT?: { client?: { clientVersion?: string } };
}

// The parts of YouTube's data that are read below. YouTube can change or leave out any of it.
type Thumbs = { url?: string }[];

interface VideoRenderer {
  videoId?: string;
  title?: unknown;
  ownerText?: unknown;
  longBylineText?: unknown;
  shortBylineText?: unknown;
  lengthText?: unknown;
  viewCountText?: unknown;
  shortViewCountText?: unknown;
  publishedTimeText?: unknown;
  thumbnail?: { thumbnails?: Thumbs };
  thumbnailOverlays?: unknown;
}

interface LockupPart {
  text?: unknown;
  leadingIcon?: { name?: string };
}

interface Lockup {
  contentId?: string;
  contentType?: string;
  metadata?: {
    lockupMetadataViewModel?: {
      title?: unknown;
      metadata?: { contentMetadataViewModel?: { metadataRows?: { metadataParts?: LockupPart[] }[] } };
    };
  };
  contentImage?: { thumbnailViewModel?: { image?: { sources?: Thumbs } } };
}

interface ShortsLockup {
  onTap?: { innertubeCommand?: { reelWatchEndpoint?: { videoId?: string } } };
  overlayMetadata?: { primaryText?: unknown; secondaryText?: unknown };
  accessibilityText?: unknown;
  thumbnail?: { sources?: Thumbs };
}

interface ReelItem {
  videoId?: string;
  headline?: unknown;
  viewCountText?: unknown;
  thumbnail?: { thumbnails?: Thumbs };
}

interface ChannelRenderer {
  channelId?: string;
  title?: unknown;
  thumbnail?: { thumbnails?: Thumbs };
  subscriberCountText?: unknown;
  videoCountText?: unknown;
}

/** Reads a balanced JSON object starting exactly at `start` (which must be '{'). */
function readObjectAt(text: string, start: number): { value: unknown; end: number } | undefined {
  if (text[start] !== '{') {
    return undefined;
  }
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') {
        i++;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
    } else if (c === '{') {
      depth++;
    } else if (c === '}' && --depth === 0) {
      try {
        return { value: JSON.parse(text.slice(start, i + 1)), end: i + 1 };
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Decodes a JS single-quoted string literal starting at `start` (the quote). */
function readJsStringAt(text: string, start: number): string | undefined {
  if (text[start] !== "'") {
    return undefined;
  }
  let out = '';
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      return out;
    }
    if (c !== '\\') {
      out += c;
      continue;
    }
    const n = text[++i];
    if (n === 'x') {
      out += String.fromCharCode(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (n === 'u') {
      out += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16));
      i += 4;
    } else {
      out += ({ n: '\n', r: '\r', t: '\t' } as Record<string, string>)[n] ?? n;
    }
  }
  return undefined;
}

/**
 * Finds each occurrence of `marker` in `text` and returns the first one that is
 * followed (after whitespace) by a parseable JSON object, or a JS string holding one.
 */
export function extractJsonAfter(text: string, marker: string, from = 0): { value: unknown; end: number } | undefined {
  for (let at = text.indexOf(marker, from); at >= 0; at = text.indexOf(marker, at + 1)) {
    let i = at + marker.length;
    while (/\s/.test(text[i] ?? '')) {
      i++;
    }
    if (text[i] === '{') {
      const found = readObjectAt(text, i);
      if (found) {
        return found;
      }
    } else if (text[i] === "'") {
      const str = readJsStringAt(text, i);
      if (str) {
        try {
          return { value: JSON.parse(str), end: i + str.length };
        } catch {
          /* keep looking */
        }
      }
    }
  }
  return undefined;
}

export function extractInitialData(html: string): unknown {
  for (const marker of ['var ytInitialData =', 'window["ytInitialData"] =', "window['ytInitialData'] ="]) {
    const found = extractJsonAfter(html, marker);
    if (found) {
      return found.value;
    }
  }
  return undefined;
}

/** Merges every `ytcfg.set({...})` call on the page into one config object. */
export function extractYtcfg(html: string): Ytcfg {
  const cfg: Ytcfg = {};
  let pos = 0;
  for (;;) {
    const found = extractJsonAfter(html, 'ytcfg.set(', pos);
    if (!found) {
      break;
    }
    Object.assign(cfg, found.value);
    pos = found.end;
  }
  return cfg;
}

export function textOf(data: unknown): string | undefined {
  if (!data) {
    return undefined;
  }
  if (typeof data === 'string') {
    return data;
  }
  const node = data as { simpleText?: unknown; content?: unknown; runs?: { text?: string }[] };
  if (typeof node.simpleText === 'string') {
    return node.simpleText;
  }
  if (typeof node.content === 'string') {
    return node.content;
  }
  if (Array.isArray(node.runs)) {
    return node.runs.map((r) => r.text ?? '').join('');
  }
  return undefined;
}

function lastThumb(list: Thumbs | undefined): string | undefined {
  if (!Array.isArray(list) || list.length === 0) {
    return undefined;
  }
  return list[list.length - 1]?.url;
}

/** Depth-first search for the first value under `key` that satisfies `pred`. */
function findKey(node: unknown, key: string, pred: (v: unknown) => boolean = () => true): unknown {
  if (!node || typeof node !== 'object') {
    return undefined;
  }
  if (Array.isArray(node)) {
    for (const v of node) {
      const r = findKey(v, key, pred);
      if (r !== undefined) {
        return r;
      }
    }
    return undefined;
  }
  const fields = node as Record<string, unknown>;
  if (key in fields && pred(fields[key])) {
    return fields[key];
  }
  for (const v of Object.values(fields)) {
    const r = findKey(v, key, pred);
    if (r !== undefined) {
      return r;
    }
  }
  return undefined;
}

/** The resume-bar percentage in a thumbnail's overlays, in either of YouTube's formats. */
function percentIn(node: unknown): number | undefined {
  const v =
    findKey(node, 'percentDurationWatched', (x) => typeof x === 'number') ??
    findKey(node, 'startPercent', (x) => typeof x === 'number');
  return typeof v === 'number' ? Math.max(0, Math.min(100, Math.round(v))) : undefined;
}

function channelIdIn(node: unknown): string | undefined {
  return findKey(node, 'browseId', (v) => typeof v === 'string' && v.startsWith('UC')) as string | undefined;
}

function fromVideoRenderer(r: VideoRenderer | undefined): HistoryItem | undefined {
  if (!r?.videoId) {
    return undefined;
  }
  const owner = r.ownerText ?? r.longBylineText ?? r.shortBylineText;
  return {
    videoId: r.videoId,
    title: textOf(r.title) ?? '',
    channelName: textOf(owner),
    channelId: channelIdIn(owner),
    duration: textOf(r.lengthText),
    viewCountText: textOf(r.viewCountText) ?? textOf(r.shortViewCountText),
    publishedText: textOf(r.publishedTimeText),
    thumbnail: lastThumb(r.thumbnail?.thumbnails),
    progressPercent: percentIn(r.thumbnailOverlays),
    isShort: false,
  };
}

function fromLockup(r: Lockup | undefined): HistoryItem | undefined {
  if (!r?.contentId) {
    return undefined;
  }
  if (r.contentType && r.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') {
    return undefined;
  }
  const meta = r.metadata?.lockupMetadataViewModel;
  const rows = meta?.metadata?.contentMetadataViewModel?.metadataRows ?? [];
  const parts = rows.flatMap((row) => row.metadataParts ?? []);
  const text = (p: LockupPart) => textOf(p?.text) ?? '';
  // Channel pages show views as "1.3m" with a play icon; other pages say "1.3M views".
  const viewPart = parts.find((p) => /PLAY|VIEW|EYE/i.test(p.leadingIcon?.name ?? '') || /view|visning/i.test(text(p)));
  const publishedPart = parts.find((p) => /\bago\b|sedan|streamed|sändes/i.test(text(p)));
  const channelPart =
    parts.find((p) => p !== viewPart && p !== publishedPart && findKey(p, 'browseEndpoint')) ??
    parts.find((p) => p !== viewPart && p !== publishedPart && text(p) && !/^[\d.,\s]+[kmb]?$/i.test(text(p)));
  const views = viewPart ? text(viewPart) : undefined;
  const badge = findKey(r.contentImage, 'thumbnailBadgeViewModel') as { text?: string } | undefined;
  return {
    videoId: r.contentId,
    title: textOf(meta?.title) ?? '',
    channelName: channelPart ? text(channelPart) : undefined,
    channelId: channelIdIn(r.metadata),
    duration: badge?.text,
    viewCountText: views && !/view|visning/i.test(views) ? `${views} views` : views,
    publishedText: publishedPart ? text(publishedPart) : undefined,
    thumbnail: lastThumb(r.contentImage?.thumbnailViewModel?.image?.sources),
    progressPercent: percentIn(r.contentImage),
    isShort: false,
  };
}

function fromShortsLockup(r: ShortsLockup | undefined): HistoryItem | undefined {
  const videoId =
    r?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ??
    (findKey(r, 'videoId', (v) => typeof v === 'string') as string | undefined);
  if (!r || !videoId) {
    return undefined;
  }
  return {
    videoId,
    title: textOf(r.overlayMetadata?.primaryText) ?? textOf(r.accessibilityText) ?? '',
    viewCountText: textOf(r.overlayMetadata?.secondaryText),
    thumbnail: lastThumb(r.thumbnail?.sources),
    isShort: true,
  };
}

function fromReelItem(r: ReelItem | undefined): HistoryItem | undefined {
  if (!r?.videoId) {
    return undefined;
  }
  return {
    videoId: r.videoId,
    title: textOf(r.headline) ?? '',
    viewCountText: textOf(r.viewCountText),
    thumbnail: lastThumb(r.thumbnail?.thumbnails),
    isShort: true,
  };
}

/** Each takes the value stored under its key, and checks that it holds a video. */
const EXTRACTORS: Record<string, (r: never) => HistoryItem | undefined> = {
  videoRenderer: fromVideoRenderer,
  // "Up next" suggestions beside a video, in YouTube's older layout.
  compactVideoRenderer: fromVideoRenderer,
  // Rows of a playlist, such as your Liked videos.
  playlistVideoRenderer: fromVideoRenderer,
  lockupViewModel: fromLockup,
  shortsLockupViewModel: fromShortsLockup,
  reelItemRenderer: fromReelItem,
};

function continuationTokenIn(node: unknown): string | undefined {
  return findKey(node, 'token', (v) => typeof v === 'string' && v.length > 20) as string | undefined;
}

/**
 * Walks an initial-data or continuation response and returns the watched videos
 * in page order (most recent first), plus the token for the next page.
 */
export function parseHistory(data: unknown, startDayLabel?: string): ParsedPage {
  const items: HistoryItem[] = [];
  let dayLabel = startDayLabel;
  let continuation: string | undefined;

  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'itemSectionRenderer') {
        const header = (value as { header?: { itemSectionHeaderRenderer?: { title?: unknown } } } | undefined)?.header;
        const label = textOf(header?.itemSectionHeaderRenderer?.title) ?? textOf(findKey(header, 'title'));
        if (label) {
          dayLabel = label;
        }
        walk(value);
      } else if (key === 'continuationItemRenderer') {
        // The first one belongs to the main list; later ones are for side panels.
        continuation ??= continuationTokenIn(value);
      } else if (key in EXTRACTORS) {
        const item = EXTRACTORS[key](value as never);
        if (item) {
          items.push({ ...item, dayLabel });
        }
      } else if (key === 'responseContext' || key === 'frameworkUpdates' || key === 'topbar') {
        // Not part of the history list.
      } else {
        walk(value);
      }
    }
  };

  walk(data);
  return { items, continuation, lastDayLabel: dayLabel };
}

export interface ChannelItem {
  channelId: string;
  name: string;
  thumbnail?: string;
  subscriberText?: string;
}

function absUrl(u: string | undefined): string | undefined {
  return u?.startsWith('//') ? `https:${u}` : u;
}

/** Reads the channel list on /feed/channels (the channels you subscribe to). */
export function parseChannelList(data: unknown): { channels: ChannelItem[]; continuation?: string } {
  const channels: ChannelItem[] = [];
  let continuation: string | undefined;
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const r = value as ChannelRenderer | undefined;
      if ((key === 'channelRenderer' || key === 'gridChannelRenderer') && r?.channelId) {
        channels.push({
          channelId: r.channelId,
          name: textOf(r.title) ?? r.channelId,
          thumbnail: absUrl(lastThumb(r.thumbnail?.thumbnails)),
          subscriberText: textOf(r.subscriberCountText) ?? textOf(r.videoCountText),
        });
      } else if (key === 'continuationItemRenderer') {
        continuation ??= continuationTokenIn(r);
      } else if (key !== 'responseContext' && key !== 'frameworkUpdates' && key !== 'topbar' && key !== 'header') {
        walk(r);
      }
    }
  };
  walk(data);
  return { channels, continuation };
}
