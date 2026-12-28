import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  channelMatcher,
  matchClips,
  mergeByDate,
  nebulaOnlyClips,
  parseDuration,
  type Clip,
  type NebulaEpisode,
} from '../src/nebula.ts';
import { applyPlays, toPlay, type NebulaPlay } from '../src/nebulahistory.ts';
import type { StoredVideo } from '../src/messages.ts';
import { placeNebulaPlays } from '../src/storage.ts';
import { agoToTime } from '../src/dates.ts';

const NOW = Date.parse('2026-12-26T22:30:00Z');

const ch = (title: string, slug = title.toLowerCase().replace(/[^a-z0-9]/g, ''), aliases: string[] = []) => ({
  id: slug,
  slug,
  title,
  aliases,
});
const find = channelMatcher([
  ch('Wendover', 'wendover', ['ext']),
  ch('Wendover — The Logistics of X', 'thelogisticsofx'),
  ch('MrMobile'),
  ch('Tom Scott: England', 'tomscott'),
  ch('SarahZ'),
  ch('Epic History', 'epichistorytv'),
  ch('Schaffrillas Productions', 'schaffrillas'),
  ch('The Prince'),
  ch('münecat', 'munecat'),
  ch('Real Engineering'),
  ch('Half as Interesting', 'halfasinteresting', ['hai']),
  ch('Dave Wiskus', 'dwiskus'),
  ch('Money & Macro'),
  ch('TLDR News UK', 'tldrnewsuk'),
  ch('TLDR News EU', 'tldrnewseu'),
]);

test('channels match by name, allowing for small differences', () => {
  const slug = (name: string) => find(name)?.slug;
  assert.equal(slug('Wendover Productions'), 'wendover');
  assert.equal(slug('MrMobile [Michael Fisher]'), 'mrmobile');
  assert.equal(slug('Sarah Z'), 'sarahz');
  assert.equal(slug('Epic History TV'), 'epichistorytv');
  assert.equal(slug('Schaffrillas Productions'), 'schaffrillas');
  assert.equal(slug('münecat'), 'munecat');
  assert.equal(slug('Money & Macro'), 'moneymacro');
  assert.equal(slug('dwiskus'), 'dwiskus');
});

test('channels that only look alike do not match', () => {
  const others = ['EXT', 'Hai', 'Tom Scott', 'Prince', 'TLDR News', 'Real Engineering Podcast', 'Official Channel', ''];
  for (const name of others) {
    assert.equal(find(name), undefined, name);
  }
});

test('durations', () => {
  assert.equal(parseDuration('12:34'), 754);
  assert.equal(parseDuration('1:02:03'), 3723);
  assert.equal(parseDuration('LIVE'), undefined);
  assert.equal(parseDuration(undefined), undefined);
});

// Real listings of both sites, read on 26 Dec 2026: "title|length|age" and "title|length|date".
const yt = (rows: string[]): Clip[] =>
  rows.map((r) => {
    const [title, duration, publishedText] = r.split('|');
    return { videoId: title, title, duration, publishedText, publishedAt: agoToTime(publishedText, NOW) };
  });
const neb = (rows: string[]): NebulaEpisode[] =>
  rows.map((r) => {
    const [title, duration, date] = r.split('|');
    return { slug: title, title, duration: parseDuration(duration), publishedAt: Date.parse(date) };
  });
const pairs = (y: string[], n: string[]) =>
  Object.fromEntries([...matchClips(yt(y), neb(n), NOW)].map(([id, e]) => [id, e.title]));

const LEGAL_YT = [
  'Trump Plays Lawyer|11:33|4 days ago',
  'Trump Doesn’t Understand How Vetoes Work|20:42|5 days ago',
  'Charges For ICE Agent Who Shot Alex Pretti|30:01|6 days ago',
  'What it Means That Teenagers Killed Jackie Liang|26:57|9 days ago',
  'Congress Just Unlocked the Epstein Files|26:13|10 days ago',
  "Trump Steals Kids' Settlement To Pay For Arch|27:36|12 days ago",
  'Real Criminal Prosecutor v. GTA 6 YouTube|34:26|13 days ago',
  'ICE Agent Facing 6 Years|27:07|2 wk ago',
  'Huang Testimony Gave Me Lawyer-Nightmares|36:36|2 wk ago',
  'Congress v. SCOTUS Is About to Get Nasty|25:08|2 wk ago',
  'Trump’s Crypto Company Implodes|25:30|3 wk ago',
  'Are You Kidding Me?|30:50|3 wk ago',
  'Coyote v.s. ACME is Incredible|50:30|4 wk ago',
  'Two Courts Block Trump Arch|26:40|1 mo ago',
  'Ethan Klein v. Hila Klein|25:03|1 mo ago',
  'Trump’s DOJ Implodes|27:03|1 mo ago',
  'UK Criminal Law Hits Different|28:52|1 mo ago',
  "Trump's Lawyer Keeps Breaking The Law|26:05|1 mo ago",
];
const LEGAL_NEB = [
  'Trump Plays Lawyer|11:04|2026-12-22',
  'Trump Doesn’t Understand How Vetoes Work|20:12|2026-12-21',
  'Does Federal Immunity Protect Alex Pretti’s Killer?|31:30|2026-12-19',
  'Teenagers Killed Jackie Liang|23:05|2026-12-17',
  'Congress Passes New Epstein Files Law|24:10|2026-12-16',
  'Trump Hijacks TikTok Settlement To Pay For Arch|25:12|2026-12-14',
  'Prosecuting All You Degenerate GTA6 Gamers|32:56|2026-12-13',
  'ICE Agent Faces Six Years in Prison After Pointing a Gun on Drivers|24:05|2026-12-11',
  'Can Congress Really Defund the Supreme Court?|24:12|2026-12-08',
  'Trump’s Crypto Company Implodes|23:09|2026-12-05',
  "Jensen Huang's Legal Liability|27:47|2026-12-01",
  'Lawyer Reacts to Coyote vs. ACME|45:46|2026-11-25',
  'Trump’s Arch Is Illegal - Two Judges Already Said So|24:37|2026-11-24',
  'Ethan Klein v. Hila Klein|21:19|2026-11-23',
  'Trump’s DOJ Collapsing|25:11|2026-11-18',
  'Russell Brand Took the Stand|25:41|2026-11-13',
  'Trump Pardoned a Billionaire. Alina Habba Got $50m|24:47|2026-10-28',
  'Trump Keeps Chopping Down Trees|16:55|2026-10-24',
];
const REAL_YT = [
  "Why Solar Won't Work on the Moon|31:36|7 days ago",
  'The Insane Engineering of Nokia 3310|13:27|2 wk ago',
  'A New Way to Achieve Nuclear Fusion: Pacific Fusion|23:57|3 wk ago',
  'What Is Worth Saving Before the ISS Deorbits?|20:59|1 mo ago',
  'The Rise and Fall of the Concorde|40:09|1 mo ago',
  "The Plane That's 38% Nose|20:16|3 mo ago",
  'NASA’s Next Monster Telescope|21:51|3 mo ago',
  'The Dark Side of the World’s Lightest Structural Metal|15:08|6 mo ago',
  'The Insane Engineering of the V-22 Osprey|23:08|8 mo ago',
  'How We Built the ISS - Part 2|28:24|1 yr ago',
  'How We Built The ISS|36:05|1 yr ago',
  'Solar Farms in Space - Reflect Orbital|31:18|1 yr ago',
  'The Age of Laser Warfare Has Begun|23:20|1 yr ago',
  'The Insane Engineering of the P-38 Lightning|26:44|1 yr ago',
  'Geothermal Energy is Changing | Quaise Energy Documentary|21:54|1 yr ago'.replace(' | ', ' - '),
];
const REAL_NEB = [
  "Why Solar Won't Work on the Moon|29:11|2026-12-19",
  'A New Way to Achieve Nuclear Fusion: Pacific Fusion|22:04|2026-12-05',
  'What Can Be Saved Before it Happens?|19:30|2026-11-01',
  'The Unconventional Engineering of the X-59|18:07|2026-09-26',
  "NASA's Next Monster Telescope|18:50|2026-08-29",
  'The Material Science of Magnesium|13:16|2026-06-06',
  'The Insane Engineering of the V-22 Osprey|21:36|2026-04-24',
  'The Anatomy of the Nokia 3310|10:47|2026-03-14',
  'How The ISS Solved Its Biggest Problems|26:20|2025-12-12',
  'The Insane Engineering of the ISS|33:54|2025-12-06',
  'Solar Farms in Space|29:01|2025-11-29',
  'The Age of Laser Weapons Has Begun|20:53|2025-10-24',
  'The Unique Engineering of the P-38 Lightning|23:34|2025-06-27',
  'Geothermal Energy is Changing|20:13|2025-02-28',
  'The V-22 Osprey and why it keeps crashing|20:52|2025-01-31',
  'The Insane Engineering of the F-14 Tomcat|25:28|2024-12-06',
];

test('clips match across reworded titles, and nothing matches wrongly', () => {
  assert.deepEqual(pairs(LEGAL_YT, LEGAL_NEB), {
    'Trump Plays Lawyer': 'Trump Plays Lawyer',
    'Trump Doesn’t Understand How Vetoes Work': 'Trump Doesn’t Understand How Vetoes Work',
    'Trump’s Crypto Company Implodes': 'Trump’s Crypto Company Implodes',
    'Ethan Klein v. Hila Klein': 'Ethan Klein v. Hila Klein',
    'What it Means That Teenagers Killed Jackie Liang': 'Teenagers Killed Jackie Liang',
    'Congress Just Unlocked the Epstein Files': 'Congress Passes New Epstein Files Law',
    'ICE Agent Facing 6 Years': 'ICE Agent Faces Six Years in Prison After Pointing a Gun on Drivers',
    "Trump Steals Kids' Settlement To Pay For Arch": 'Trump Hijacks TikTok Settlement To Pay For Arch',
    'Trump’s DOJ Implodes': 'Trump’s DOJ Collapsing',
    'Coyote v.s. ACME is Incredible': 'Lawyer Reacts to Coyote vs. ACME',
    'Two Courts Block Trump Arch': 'Trump’s Arch Is Illegal - Two Judges Already Said So',
  });
  assert.deepEqual(pairs(REAL_YT, REAL_NEB), {
    "Why Solar Won't Work on the Moon": "Why Solar Won't Work on the Moon",
    'A New Way to Achieve Nuclear Fusion: Pacific Fusion': 'A New Way to Achieve Nuclear Fusion: Pacific Fusion',
    'NASA’s Next Monster Telescope': "NASA's Next Monster Telescope",
    'The Insane Engineering of the V-22 Osprey': 'The Insane Engineering of the V-22 Osprey',
    'Solar Farms in Space - Reflect Orbital': 'Solar Farms in Space',
    'Geothermal Energy is Changing - Quaise Energy Documentary': 'Geothermal Energy is Changing',
    'The Insane Engineering of the P-38 Lightning': 'The Unique Engineering of the P-38 Lightning',
    'The Age of Laser Warfare Has Begun': 'The Age of Laser Weapons Has Begun',
    'How We Built The ISS': 'The Insane Engineering of the ISS',
    'What Is Worth Saving Before the ISS Deorbits?': 'What Can Be Saved Before it Happens?',
    // No word in common, but the only ones left that fit by length and date.
    "The Plane That's 38% Nose": 'The Unconventional Engineering of the X-59',
    'The Dark Side of the World’s Lightest Structural Metal': 'The Material Science of Magnesium',
  });
});

test('without a date, only near-identical titles match; Shorts never do', () => {
  const eps = neb(['Whatever Happened to Fire Escapes?|15:23|2026-10-15', 'How to Demolish a Bridge|15:32|2026-06-10']);
  const m = matchClips([
    { videoId: 'a', title: 'Whatever happened to fire escapes', duration: '18:07' },
    { videoId: 'b', title: 'Bridge Demolition is Complicated', duration: '17:56' },
    { videoId: 'c', title: 'How to Demolish a Bridge', isShort: true },
  ], eps, NOW);
  assert.deepEqual([...m.keys()], ['a']);
});

// Real listings again, read on 28 Dec 2026. "plus" is what Nebula marks as extras for its subscribers.
const WEEKES_YT = [
  'What Went Wrong With The Vampire Lestat|50:15|3 wk ago',
  'The Werewolf Gender Gap|26:52|1 mo ago',
  'I Watched EVERY Carrie Movie & TV Show & I Have Thoughts|1:03:29|2 mo ago',
  'Star Trek: DS9, The Bell Riots, & Our Reality|33:34|2 mo ago',
  'That Time Xena Invented the Musical Episode|44:39|3 mo ago',
];
const WEEKES_NEB = neb([
  'The Arrowverse Was a Weird Time|1:41:17|2026-12-26',
  'Anime vs Media Literacy - Anime Court|17:26|2026-12-22',
  'What Went Wrong With The Vampire Lestat?|53:25|2026-12-01',
  'Where Are the She-Wolves?|25:13|2026-10-31',
  'Which Carrie Adaptation is ACTUALLY the Best?|1:04:24|2026-10-22',
  'Star Trek, The Bell Riots and the Road to Utopia|31:11|2026-09-27',
  'That Time Xena Invented The Musical Episode|44:22|2026-09-03',
]).map((e, i) => (i < 2 ? { ...e, exclusive: true as const } : e));

test('clips with entirely different titles match when only one is left that fits', () => {
  const m = matchClips(yt(WEEKES_YT), WEEKES_NEB, NOW);
  assert.equal(m.get('The Werewolf Gender Gap')?.slug, 'Where Are the She-Wolves?');
  assert.equal(
    m.get('I Watched EVERY Carrie Movie & TV Show & I Have Thoughts')?.slug,
    'Which Carrie Adaptation is ACTUALLY the Best?',
  );
  assert.equal(m.size, WEEKES_YT.length);
});

test('leftovers do not match when two fit, or when the clip may not be on YouTube yet', () => {
  const two = neb(['Something Else|20:00|2026-09-20', 'Another Thing|20:10|2026-09-21']);
  assert.equal(matchClips(yt(['Unrelated Words|20:30|3 mo ago']), two, NOW).size, 0);
  const fresh = neb(['Something Else|20:00|2026-12-24']);
  assert.equal(matchClips(yt(['Unrelated Words|20:30|2 days ago']), fresh, NOW).size, 0);
});

test('an extra for subscribers does not match the clip it goes with', () => {
  const [clip] = neb(['My 7 Personal Masterpiece Albums|21:30|2026-12-20']);
  const extra = [{ ...clip, exclusive: true as const }];
  const clips = yt(['The Only 7 Masterpiece Albums Ever Made|21:45|6 days ago']);
  assert.equal(matchClips(clips, extra, NOW).size, 0);
});

test('what you said about a pair comes first', () => {
  const y = yt(['Same Name Here|10:00|2 days ago', 'Other Clip|50:00|2 days ago']);
  const n = neb(['Same Name Here|9:30|2026-12-24']);
  assert.deepEqual([...matchClips(y, n, NOW).keys()], ['Same Name Here']);
  assert.deepEqual([...matchClips(y, n, NOW, { 'Same Name Here': 'Other Clip' }).keys()], ['Other Clip']);
  assert.equal(matchClips(y, n, NOW, { 'Same Name Here': null }).size, 0);
});

test('only on Nebula: its own clips, and new ones YouTube did not have yet', () => {
  const eps: NebulaEpisode[] = [
    ...neb(['Out in 2 days|10:00|2026-12-26', 'First here|10:00|2026-12-20', 'Before the list|10:00|2026-12-01']),
    { ...neb(['Extra|10:00|2025-01-01'])[0], exclusive: true },
    ...neb(['Old and renamed|10:00|2026-06-01', 'On both|10:00|2026-12-19']),
  ];
  const known = [{ from: Date.parse('2026-12-10'), to: Date.parse('2026-12-25') }];
  const slugs = (yours = {}) =>
    nebulaOnlyClips(eps, new Set(['On both']), known, NOW, yours).map((c) => c.slug + (c.early ? ' (early)' : ''));
  assert.deepEqual(slugs(), ['First here (early)', 'Extra']);
  // Yours: one that's on YouTube, and one that isn't.
  assert.deepEqual(slugs({ 'First here': 'someVideo', 'Old and renamed': null }), ['Extra', 'Old and renamed']);
});

test('Nebula clips go between uploads by date', () => {
  const at = (id: string, publishedAt?: number) => ({ id, publishedAt });
  const merged = mergeByDate([at('a', 50), at('no date'), at('b', 30)], [at('x', 60), at('y', 40), at('z', 1)]);
  assert.deepEqual(merged.map((v) => v.id), ['x', 'a', 'no date', 'y', 'b', 'z']);
});

/** Stored videos with only the fields a test needs. */
const history = (videos: Record<string, Partial<StoredVideo>>) => videos as Record<string, StoredVideo>;

test('clips watched on Nebula keep their place in the history when YouTube syncs', () => {
  const at = (h: number) => new Date(2026, 11, 26, h).getTime();
  const videos = history({
    y1: { videoId: 'y1', watchedDate: '2026-12-26', watchedAt: at(20) },
    y2: { videoId: 'y2', watchedDate: '2026-12-26', watchedAt: at(10) },
    y3: { videoId: 'y3', watchedDate: '2026-12-25' },
    n1: { videoId: 'n1', watchedDate: '2026-12-26', watchedAt: at(15), watchedOn: 'nebula' },
    n2: { videoId: 'n2', watchedDate: '2026-12-26', watchedAt: at(21), watchedOn: 'nebula' },
  });
  assert.deepEqual(placeNebulaPlays(['y1', 'y2', 'y3', 'n2', 'n1'], videos), ['n2', 'y1', 'n1', 'y2', 'y3']);
});

const play = (slug: string, at: number, percent: number, extra = {}): NebulaPlay => ({
  slug,
  title: slug,
  at,
  percent,
  duration: 600,
  channelSlug: 'wendover',
  channelName: 'Wendover',
  ...extra,
});
const day = (d: number, h = 12) => new Date(2026, 11, d, h).getTime();

test('Nebula history merges into the YouTube history, once', () => {
  const videos = history({
    a: { videoId: 'a', title: 'A', watchedDate: '2026-12-20', progressPercent: 10 },
    b: { videoId: 'b', title: 'B', watchedDate: '2026-12-10', progressPercent: 95 },
    c: { videoId: 'c', title: 'C', watchedDate: '2026-12-01' },
  });
  const plays = [
    play('na', day(15), 100),
    play('nb', day(22), 40),
    play('only', day(5), 50),
    play('unseen', day(18), 30),
    play('nc', day(1), 20),
  ];
  const matches = {
    channels: { UCw: 'wendover' },
    clips: {
      a: { slug: 'na', title: '' },
      b: { slug: 'nb', title: '' },
      c: { slug: 'nc', title: '' },
      d: { slug: 'unseen', title: '' },
    },
  };
  const r = applyPlays(videos, ['a', 'b', 'c'], plays, matches, 1)!;
  assert.deepEqual(r.order, ['b', 'a', 'd', 'nebula:only', 'c']);
  // Watched later on YouTube, but further on Nebula.
  assert.equal(r.videos.a.watchedDate, '2026-12-20');
  assert.equal(r.videos.a.progressPercent, 100);
  // Watched later on Nebula, but further on YouTube.
  assert.equal(r.videos.b.watchedDate, '2026-12-22');
  assert.equal(r.videos.b.progressPercent, 95);
  // An old entry with no figure counts as played; a partial play doesn't undo that.
  assert.equal(r.videos.c.progressPercent, undefined);
  assert.equal(r.videos['nebula:only'].channelId, 'UCw');
  assert.equal(r.videos['nebula:only'].duration, '10:00');
  assert.equal(applyPlays(r.videos, r.order, plays, matches, 2), undefined);

  // Its YouTube version turns up later.
  const later = applyPlays(
    r.videos,
    r.order,
    plays,
    { ...matches, clips: { ...matches.clips, e: { slug: 'only', title: '' } } },
    3,
  )!;
  assert.deepEqual(later.order, ['b', 'a', 'd', 'e', 'c']);
  assert.equal(later.videos['nebula:only'], undefined);
});

test('a viewing recorded live and then read from Nebula stays one viewing', () => {
  const v = history({
    a: { videoId: 'a', watchedAt: day(20, 12), watchedDate: '2026-12-20', watchedOn: 'nebula', progressPercent: 80 },
  });
  const m = { channels: {}, clips: { a: { slug: 'na', title: '' } } };
  assert.equal(applyPlays(v, ['a'], [play('na', day(20, 12) + 500_000, 80)], m, 1), undefined);
  assert.equal(applyPlays(v, ['a'], [play('na', day(20, 18), 80)], m, 1)!.videos.a.watchedAt, day(20, 18));
});

test('reads Nebula history entries', () => {
  const e = {
    slug: 's',
    title: 'T',
    duration: 200,
    channel_slug: 'c',
    channel_title: 'C',
    images: { thumbnail: { src: 'https://images.nebula.tv/x' } },
  };
  const at = '2026-12-20T10:00:00Z';
  assert.equal(toPlay(e, { value: 50, completed: false, updated_at: at })?.percent, 25);
  assert.equal(toPlay(e, { value: 0, completed: true, updated_at: at })?.percent, 100);
  assert.equal(toPlay(e, { value: 0, completed: false, updated_at: at }), undefined);
  assert.equal(toPlay(e, undefined), undefined);
});
