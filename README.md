# Tubarium (Firefox extension)

A clean, personal view of your YouTube watch history.

- **History**: everything you've watched, grouped by day, with search and a Hide Shorts switch.
  Each clip is marked **Subscribed** or **Not subscribed** (from your synced subscriptions).
- **Channels**: the channels you subscribe to: channels with new uploads first, then by latest upload. A red **N new** badge shows
  unwatched uploads that appeared since you last opened that channel's page.
  - **Ratings**: click the stars on a channel card or channel page to rate it 1–5; click the same star
    again to clear it. **Sort by** above the grid: New uploads first, Latest upload, Rating, or Name.
    **Only with new uploads** hides channels with nothing new.
  - **Tags** live in the sidebar. Type in **Find a tag** to filter the list. Only tags that are on at least one channel
    are listed; a tag disappears when you remove it from its last channel. Name a tag `Group/Tag` (like `Topic/Science`) to file it under a collapsible group.
    Click a tag to show its channels; Shift-click adds more tags to the filter (channels with all of them; a + shows on the tag while you hold Shift); × removes a tag from the filter.
    **Untagged** finds channels
    you haven't sorted yet. Drag a tag onto a channel, or a channel onto a tag; or click **+** on a
    channel card and type: matching tags are suggested, and Enter picks one or creates a new tag.
- **Channel page**: click a channel (or a channel name on the History page). **Not watched** lists
  its uploads you haven't seen, **All uploads** shows everything with watched ones dimmed, and
  **Your history** shows what you watched. The **Tags** row under the name shows the channel's tags (× removes);
  type in its box to get suggestions, and press Enter to add one or create a new tag. Each upload shows when it was posted and its views.
  **Mark watched** on an upload (or **Mark all as watched** above the list) hides it from Not watched and
  the new-uploads badge without playing it; **Unmark** under All uploads undoes it. Marks don't go into your history.
  **Not interested** next to it hides the clip for good from the channel page, the new-uploads badge and Discover
  (it stays in your history if you watched it); **Undo** in the status line brings it back.
  In **History** (and a channel's **Your history**) each clip also has **Not interested**: it stays in your history,
  dimmed and labelled, but no longer counts toward recommendations (Discover's seeds and channel taste).
  **Interested after all** undoes it.
  YouTube only gives a relative age ("3 months ago"), so older dates are approximate (marked ~).
  Uploads are read in a background YouTube tab and cached for a day; **Load older uploads** goes further back.
- **Discover** (experimental) tries two ways to find things worth watching. Both skip what you've seen and Shorts,
  and each suggestion says why it's there; **Mark watched** hides one you don't want.
  Each suggestion is marked **Subscribed** or **Not subscribed** (from your synced subscriptions).
  **Sort by** orders both lists by Upload date (the default; newest first), Best match, or Views.
  - **Missed hits from your channels**: unwatched uploads with at least 1.5× the views their channel usually gets
    (a new upload is compared with how far a typical video has got at that age). Channels you rated higher, and whose
    videos you tend to finish, rank higher. **Read uploads of N channels** loads the newest uploads of your top 40
    channels (rated 3+ or unrated, best rated and most watched first) in one background tab; channels rated 1–2 are skipped.
  - **Like what you liked or finished**: takes up to 15 videos you liked on YouTube or watched to the end (likes count most,
    then recent ones and channels you rated highly; at most two per channel, none from channels rated 1–2). Liked videos also
    count extra, and a channel whose videos you like ranks higher in both tabs. It reads what YouTube suggests next to each, and
    ranks what comes up next to several of them. **Only channels new to you** hides channels you follow or have watched.
- **Nebula** is optional: **Use Nebula** in **Settings** turns it on or off. It's off when you first install Tubarium. When it's off,
  Tubarium asks Nebula nothing, doesn't record what you watch there, and shows nothing from it except clips that are already in
  your history. Turning it on again brings the rest back. When it's on, channels and clips that are also on Nebula get a **Nebula** badge. With **Prefer Nebula** ticked in **Settings** (the default),
  clicking such a clip opens it on Nebula, and **Watch on YouTube** next to it opens the YouTube version. Everything else opens on YouTube.
  - Nebula doesn't say which YouTube video a clip corresponds to. Channels are matched by name, and clips by title, length and date,
    so a few clips with a completely different title are missed and open on YouTube. Point at the badge to see the clip's title on Nebula.
    When the titles differ, a channel page has **Not the same clip** to take back a wrong match.
  - **Channels you follow on Nebula** are on the **Channels** page too, even without a YouTube subscription. The page of such a channel
    lists all its Nebula clips. **Sync** reads which ones you follow with your nebula.tv sign-in, together with your Watch History.
  - **Clips that are only on Nebula** are in the channel's **Not watched** and **All uploads** lists, count as new uploads, and can be
    marked as watched. They are the ones Nebula marks as its originals or as extras for its subscribers, and clips from the last 45 days
    that have come out on Nebula first. Once such a clip is on YouTube too, the two become one, and what you marked still counts.
    If one shows up twice because the titles are too different, pick its YouTube version with **Also on YouTube…**.
    An older clip without that mark and without a match isn't listed, because it's nearly always on YouTube under another title.
    Discover doesn't suggest Nebula-only clips, since Nebula gives no view counts.
  - A channel page shows its Nebula channel. **Not the same channel** removes a wrong match, and **Set its Nebula channel** adds a missing one.
  - What you watch on Nebula in this Firefox counts in your history here, with how far you got, if the clip has a match.
    YouTube itself doesn't learn about it.
  - **Sync** also reads your Watch History from Nebula, so clips you watched earlier, or in Nebula's apps, are in **History** with the
    day, time and how far you got. The first sync reads all of it, later ones only what's new; **Full sync** reads it all again.
    You need to be signed in to nebula.tv in this Firefox. It uses that sign-in in a background nebula.tv tab, and never stores it.
    A clip that's on both sites is one entry. One with no YouTube version found opens on Nebula.
  - The channel and clip lists come from Nebula's public data, read without signing in. If you see **Allow access to Nebula**, click it once.
    **Sync** reads clips of the channels you subscribe to on YouTube and the ones you follow on Nebula. Any other channel is read when you
    open its page; until then its clips open on YouTube, and one you've watched on both sites can be in **History** twice.
    New clips of all these channels come as one list, and a channel's full list is read only the first time. **Full sync** reads each
    channel's list again, which also picks up renamed clips; it goes slowly, because Nebula refuses more than about 30 requests a minute.
- **Settings**: **Use Nebula**, **Prefer Nebula** under it, and backups.
  - **Save backup to file** writes everything the extension has stored (history, ratings, tags, marked clips, settings and the
    lists it has read) to `tubarium-backup-<date>.json` in your downloads. The file lists what you've watched, so keep it private.
  - **Restore from file…** checks the file, shows what's in it next to what you have now, and replaces your data once you confirm.
    It doesn't merge the two. **Undo** in the status line puts back what you had, until you leave or reload the page or the line changes.
- **Loading indicator**: while the extension reads anything from YouTube or Nebula, a red bar moves under the header and a label in the
  bottom-right corner says what it's reading. That includes work it starts by itself, and it shows on every page of the extension.
- **Back and forward** return you to where you were: each page remembers its search, tag filter,
  channel tab and scroll position for as long as the tab is open.
- **Sync** also reads your subscriptions list, the newest uploads from your subscriptions feed, and your **Liked videos**
  playlist. Liked clips show a 👍 Liked label everywhere. A quick sync stops once it reaches likes it already knows;
  **Full sync** reads them all again, so clips you've unliked drop out.
- **Clean player**: clicking a video opens it on youtube.com in clean mode, with recommendations,
  comments, Shorts shelves, end-screen cards and the site header hidden. Clean mode stays on for that tab.
- **Watch dates and times**: each video shows the day you watched it, taken from the history page's
  day headers. YouTube doesn't show the time there, so the extension records the exact date and time
  itself whenever you play a video (for 5+ seconds) in this Firefox.
- **How far you got**: a red bar under the thumbnail and "45% watched" or "Finished" (90%+). It comes from
  YouTube's own resume bar when you sync, and while you watch in this Firefox the extension updates it
  every 10 seconds and when you pause or leave (not during ads).
  It shows the furthest you've got, so opening a finished video again doesn't make it unfinished.
  A video only counts as played (for Not watched and the new-uploads badge) once you've reached 90%;
  half-watched videos stay in Not watched with their progress bar. Older history with no progress info counts as played.
- **Auto-sync**: opening the page syncs automatically if the last sync is more than an hour old.

## Set it up in Firefox
1. In Firefox, go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose `dist/manifest.json` in this folder.
3. Pin it: click the puzzle-piece icon in the toolbar, then the gear next to **Tubarium**, then **Pin to Toolbar**.
4. Make sure you're signed in to YouTube in this Firefox.
5. Click the Tubarium button. If it shows **Allow access to youtube.com** or **Allow access to Nebula**, click it and accept.
6. Click **Sync history**. A YouTube tab opens in the background, reads your history page by page, then closes.

To update: run `npm run build`, then press **Reload** on the extension in `about:debugging`.
While working on the code, run `npm run dev` instead: it rebuilds `dist/` whenever a file in `src/` or `static/` changes,
and the loaded extension reloads itself within a second and reopens the Tubarium page if it was open.
Load it once in `about:debugging` while `npm run dev` is running. A plain `npm run build` turns the self-reload off again.
YouTube tabs keep the old content script until you reload them.

Temporary add-ons are removed when Firefox quits, so you load it again after a restart. That can also erase what it has stored:
save a backup under **Settings** first, and restore it there afterwards.

The add-on ID is `tubarium@local` (`better-youtube@local` before v0.15.1). Firefox ties your saved history, ratings and tags
to that ID, so a new ID starts with empty data. To move over, save a backup in the old version and restore it in the new one.

## Install a signed copy
Firefox only keeps an extension after a restart if Mozilla has signed it. Each version has to be signed once:
1. Publish it as described below. Once Mozilla has approved it, install it from Tubarium's page on Mozilla's site.
2. To install a signed file instead, click the cog in `about:addons` and choose **Install Add-on From File…**.

Don't remove a temporary copy with the same ID first: installing over it keeps its data, removing it deletes it.

## Privacy
Tubarium has no server and no analytics: your history, ratings and tags stay in this Firefox. It does send requests to YouTube and
Nebula, so its manifest declares two kinds of data to Firefox, which shows them when you install it:
- **Browsing activity**: to find suggestions, it sends YouTube the IDs of videos you liked or finished, and it asks YouTube and
  Nebula for the uploads of channels you follow or watch.
- **Authentication information**: it reads your history with the sign-in you already have on each site. YouTube's sign-in goes only
  to YouTube, and Nebula's only to Nebula. Neither is stored.

It doesn't run in private windows, so nothing watched there is recorded.

## If sync fails
The status line under the buttons says why. For more detail, in `about:debugging` click **Inspect**
on Tubarium for the background, or open the YouTube tab's console (Cmd+Opt+K) and look for
lines starting with `[Tubarium]`.

## How sync works
The content script (`src/content.ts`) runs on youtube.com. In the background tab it reads the history
page's own data (`ytInitialData` and `ytcfg`), then loads older pages from YouTube's internal
`/youtubei/v1/browse` endpoint with the continuation token, signed the way YouTube's web client signs
requests. Parsing lives in `src/parse.ts` and is unit-tested. Data is stored only in the extension's
local storage. **Sync** stops after 40 videos in a row it already knows; **Full sync** reads everything.

## Develop
```
npm install
npm run build      # -> dist/
npm run dev        # rebuild on every change; the loaded extension reloads itself
npm test
npm run typecheck
npm run eslint     # finds likely mistakes in the code
npm run lint       # Mozilla's checker (web-ext lint), on dist/
npm run release    # 1. starts a new version, and makes its files in release/<version>/
npm run github     # 2. releases it on GitHub, which then uploads it to Mozilla
npm run publish    # uploads it to Mozilla from here, if GitHub couldn't
```

## Publish a new version
1. `npm run release` raises the version and makes its files. Commit that and get it onto `main` on GitHub.
2. Release it on GitHub, with `npm run github` or on GitHub's own site.
3. GitHub does the rest: it runs every check, attaches the files to the release, and uploads the add-on to Tubarium's public page on
   Mozilla's site, with its source code. Mozilla then reviews it, and Firefox updates everyone who installed it from there.

The commands build in a temporary copy and run every check first. If a check fails, nothing in this folder changes. `npm run github`
asks you to confirm, and needs GitHub's `gh` command, signed in.

**1. Release.** `npm run release` goes from 0.15.2 to 0.15.3, `npm run release minor` to 0.16.0, `npm run release major` to 1.0.0, and
`npm run release 0.17.0` to exactly that. Skip this step if a pull
request already raised the version. It opens `release/<version>/`, which has:
- `tubarium-<version>-upload.zip`: the add-on.
- `tubarium-<version>-source.zip`: the source code, which Mozilla asks for.
- `tubarium-icon-32.png`, `-64.png` and `-128.png`: the icon, for the add-on's page.

**2. GitHub.** `npm run github` stops if anything isn't committed, or if your folder isn't level with `main` on GitHub. The notes say how to
install the add-on and list the merged pull requests; you can edit them on GitHub afterwards. If you make the release on GitHub's site
instead, the tag has to be `v` and the version, such as `v0.17.0`. A draft or a pre-release isn't uploaded until you turn it into a full
release.

**3. Mozilla.** Follow it under [Actions](https://github.com/JohanZackrisson/tubarium/actions). It's in
[`.github/workflows/release.yml`](.github/workflows/release.yml), and stops if the add-on it builds differs from the one on the release.
- **Keys, once:** save your two API keys from https://addons.mozilla.org/developers/addon/api/key/ as
  [repository secrets](https://github.com/JohanZackrisson/tubarium/settings/secrets/actions): `WEB_EXT_API_KEY` (the JWT issuer) and
  `WEB_EXT_API_SECRET`. Never put them in a file here: this repository is public, and anyone with the keys can publish as you.
- **If it fails:** open the run and choose **Re-run failed jobs**, or run `npm run publish` on your computer. That makes the same checks,
  asks you to confirm, and keeps the keys in the Mac's Keychain, as "Tubarium: addons.mozilla.org".
- Mozilla takes each version number once.

## Build the exact files Mozilla receives
For add-on reviewers. The JavaScript in the submitted add-on is bundled, but not minified, by esbuild from the TypeScript in `src/`.
There is no other generated code, and no third-party library ends up in the add-on.

- Needs Node 22.13 or newer. The output is the same on macOS and Linux. All tools are open source, and their versions are fixed in `package-lock.json`.
- Run `npm ci`, then `npm run build`. The result is in `dist/`, which matches the contents of the submitted zip.

## License
[MIT](LICENSE)
