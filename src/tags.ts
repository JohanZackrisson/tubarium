// Your own tags for channels. Stored in browser.storage.local as
//   tags:        string[]                    every tag, in the order you made them
//   channelTags: Record<channelKey, string[]> tags on each channel

export interface TagState {
  tags: string[];
  channelTags: Record<string, string[]>;
}

/** Alphabetical, ignoring case and accents, in your language's order (å, ä, ö last in Swedish). */
export function sortTags(tags: string[]): string[] {
  return [...tags].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
}

export function cleanTagName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, 40);
}

export function createTag(s: TagState, name: string): TagState {
  const tag = cleanTagName(name);
  if (!tag || s.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
    return s;
  }
  return { ...s, tags: sortTags([...s.tags, tag]) };
}

export function deleteTag(s: TagState, tag: string): TagState {
  const channelTags = Object.fromEntries(
    Object.entries(s.channelTags)
      .map(([k, ts]) => [k, ts.filter((t) => t !== tag)] as const)
      .filter(([, ts]) => ts.length),
  );
  return { tags: s.tags.filter((t) => t !== tag), channelTags };
}

export function tagChannel(s: TagState, channel: string, tag: string): TagState {
  const withTag = createTag(s, tag);
  const name = withTag.tags.find((t) => t.toLowerCase() === cleanTagName(tag).toLowerCase());
  if (!name) {
    return s;
  }
  const current = withTag.channelTags[channel] ?? [];
  if (current.includes(name)) {
    return withTag;
  }
  return { ...withTag, channelTags: { ...withTag.channelTags, [channel]: sortTags([...current, name]) } };
}

export function untagChannel(s: TagState, channel: string, tag: string): TagState {
  const rest = (s.channelTags[channel] ?? []).filter((t) => t !== tag);
  const channelTags = { ...s.channelTags };
  if (rest.length) {
    channelTags[channel] = rest;
  } else {
    delete channelTags[channel];
  }
  return pruneUnused({ ...s, channelTags });
}

/** Tags exist only while some channel has them. */
export function pruneUnused(s: TagState): TagState {
  const used = new Set(Object.values(s.channelTags).flat());
  return { ...s, tags: s.tags.filter((t) => used.has(t)) };
}

export function tagCounts(s: TagState): Map<string, number> {
  const counts = new Map(s.tags.map((t) => [t, 0]));
  for (const ts of Object.values(s.channelTags)) {
    for (const t of ts) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return counts;
}

export async function loadTags(): Promise<TagState> {
  const got = await browser.storage.local.get(['tags', 'channelTags']);
  const channelTags = (got.channelTags as Record<string, string[]>) ?? {};
  return pruneUnused({
    tags: sortTags((got.tags as string[]) ?? []),
    channelTags: Object.fromEntries(Object.entries(channelTags).map(([k, ts]) => [k, sortTags(ts)])),
  });
}

export async function saveTags(s: TagState): Promise<void> {
  await browser.storage.local.set({ tags: s.tags, channelTags: s.channelTags });
}

export interface TagGroup {
  /** undefined for tags without a group. */
  name?: string;
  tags: { tag: string; label: string }[];
}

/** "Topic/Science" goes in group "Topic" as "Science". Ungrouped tags come first, then groups A–Z. */
export function groupTags(tags: string[]): TagGroup[] {
  const groups = new Map<string | undefined, TagGroup>();
  for (const tag of sortTags(tags)) {
    const i = tag.indexOf('/');
    const name = i > 0 ? tag.slice(0, i).trim() : undefined;
    const label = i > 0 ? tag.slice(i + 1).trim() || tag : tag;
    const key = name?.toLowerCase();
    if (!groups.has(key)) {
      groups.set(key, { name, tags: [] });
    }
    groups.get(key)!.tags.push({ tag, label });
  }
  const list = [...groups.values()];
  return [
    ...list.filter((g) => !g.name),
    ...sortGroups(list.filter((g) => g.name)),
  ];
}

function sortGroups(groups: TagGroup[]): TagGroup[] {
  return groups.sort((a, b) => a.name!.localeCompare(b.name!, undefined, { sensitivity: 'base', numeric: true }));
}

/** The part after the group, for showing on a channel. */
export function tagLabel(tag: string): string {
  const i = tag.indexOf('/');
  return i > 0 ? tag.slice(i + 1).trim() || tag : tag;
}

/**
 * Tags matching what you've typed: label or group starting with it first, then
 * anywhere in the name. `exclude` are tags the channel already has.
 */
export function suggestTags(all: string[], typed: string, exclude: string[] = [], limit = 8): string[] {
  const q = typed.trim().toLowerCase();
  const pool = sortTags(all).filter((t) => !exclude.includes(t));
  if (!q) {
    return pool.slice(0, limit);
  }
  const starts = pool.filter((t) => tagLabel(t).toLowerCase().startsWith(q) || t.toLowerCase().startsWith(q));
  const contains = pool.filter((t) => !starts.includes(t) && t.toLowerCase().includes(q));
  return [...starts, ...contains].slice(0, limit);
}
