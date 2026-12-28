import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractInitialData, extractYtcfg, parseChannelList, parseHistory } from '../src/parse.ts';

const video = (id: string, title: string) => ({
  videoRenderer: {
    videoId: id,
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: 'Chan', navigationEndpoint: { browseEndpoint: { browseId: 'UCabc' } } }] },
    lengthText: { simpleText: '10:01' },
    viewCountText: { simpleText: '1,234 views' },
    thumbnail: { thumbnails: [{ url: 'small' }, { url: 'big' }] },
  },
});
const lockup = (id: string, title: string) => ({
  lockupViewModel: {
    contentId: id,
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    contentImage: {
      thumbnailViewModel: {
        image: { sources: [{ url: 'lk' }] },
        overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '3:21' } }] } }],
      },
    },
    metadata: {
      lockupMetadataViewModel: {
        title: { content: title },
        metadata: {
          contentMetadataViewModel: {
            metadataRows: [
              {
                metadataParts: [
                  {
                    text: {
                      content: 'Other channel',
                      commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: 'UCxyz' } } } }],
                    },
                  },
                ],
              },
              { metadataParts: [{ text: { content: '5M views' } }] },
            ],
          },
        },
      },
    },
  },
});
const short = (id: string) => ({
  shortsLockupViewModel: {
    onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: id } } },
    overlayMetadata: { primaryText: { content: 'A short' } },
  },
});
const section = (label: string | undefined, ...items: object[]) => ({
  itemSectionRenderer: {
    header: label ? { itemSectionHeaderRenderer: { title: { simpleText: label } } } : undefined,
    contents: items,
  },
});
const cont = (token: string) => ({
  continuationItemRenderer: {
    continuationEndpoint: { continuationCommand: { token, request: 'CONTINUATION_REQUEST_TYPE_BROWSE' } },
  },
});

test('parses first page with day headers, shorts, lockups and continuation', () => {
  const data = {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    section('Today', video('a1', 'First'), { reelShelfRenderer: { items: [short('s1')] } }),
                    section('Yesterday', lockup('b2', 'Second')),
                    cont('TOKEN_'.padEnd(40, 'x')),
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };
  const page = parseHistory(data);
  assert.deepEqual(
    page.items.map((i) => [i.videoId, i.dayLabel, i.isShort]),
    [
      ['a1', 'Today', false],
      ['s1', 'Today', true],
      ['b2', 'Yesterday', false],
    ],
  );
  assert.equal(page.items[0].channelId, 'UCabc');
  assert.equal(page.items[0].thumbnail, 'big');
  assert.equal(page.items[2].channelName, 'Other channel');
  assert.equal(page.items[2].channelId, 'UCxyz');
  assert.equal(page.items[2].duration, '3:21');
  assert.equal(page.items[2].viewCountText, '5M views');
  assert.ok(page.continuation?.startsWith('TOKEN_'));
  assert.equal(page.lastDayLabel, 'Yesterday');
});

test('continuation page keeps the day label when a section has no header', () => {
  const data = {
    onResponseReceivedActions: [
      {
        appendContinuationItemsAction: {
          continuationItems: [section(undefined, video('c3', 'Third')), section('Monday', video('d4', 'Fourth'))],
        },
      },
    ],
  };
  const page = parseHistory(data, 'Yesterday');
  assert.deepEqual(page.items.map((i) => i.dayLabel), ['Yesterday', 'Monday']);
  assert.equal(page.continuation, undefined);
});

test('extracts ytInitialData and merged ytcfg from HTML', () => {
  const html = `<script>ytcfg.set({"LOGGED_IN":true,"X":"a});b"});</script>
<script>ytcfg.set({"INNERTUBE_API_KEY":"k"});</script>
<script>var ytInitialData = {"a":{"b":"}"}};</script>`;
  assert.deepEqual(extractInitialData(html), { a: { b: '}' } });
  assert.deepEqual(extractYtcfg(html), { LOGGED_IN: true, X: 'a});b', INNERTUBE_API_KEY: 'k' });
});

test('skips ytcfg.set calls with string arguments and reads string-encoded ytInitialData', () => {
  const html = `<script>window.ytcfg.set('EMERGENCY_BASE_URL', '/error_204?a=1'); var x = {not: json};</script>
<script>ytcfg.set({"LOGGED_IN":true});</script><script>var ytInitialData = '\\x7b\\x22a\\x22:1\\x7d';</script>`;
  assert.deepEqual(extractYtcfg(html), { LOGGED_IN: true });
  assert.deepEqual(extractInitialData(html), { a: 1 });
});

test('parses a channel Videos tab grid', () => {
  const data = {
    metadata: { channelMetadataRenderer: { title: 'Chan' } },
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                richGridRenderer: {
                  contents: [
                    { richItemRenderer: { content: video('v1', 'One') } },
                    { richItemRenderer: { content: lockup('v2', 'Two') } },
                    cont('CHANTOKEN'.padEnd(40, 'y')),
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };
  const page = parseHistory(data);
  assert.deepEqual(page.items.map((i) => i.videoId), ['v1', 'v2']);
  assert.ok(page.continuation?.startsWith('CHANTOKEN'));
});

test('parses the subscriptions channel list', () => {
  const data = {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                sectionListRenderer: {
                  contents: [
                    section(undefined, {
                      shelfRenderer: {
                        content: {
                          expandedShelfContentsRenderer: {
                            items: [
                              {
                                channelRenderer: {
                                  channelId: 'UCa',
                                  title: { simpleText: 'Alpha' },
                                  thumbnail: { thumbnails: [{ url: '//yt3.example/a.jpg' }] },
                                  subscriberCountText: { simpleText: '1.2M subscribers' },
                                },
                              },
                              { channelRenderer: { channelId: 'UCb', title: { simpleText: 'Beta' } } },
                            ],
                          },
                        },
                      },
                    }),
                    cont('SUBTOKEN'.padEnd(40, 'z')),
                  ],
                },
              },
            },
          },
        ],
      },
    },
  };
  const { channels, continuation } = parseChannelList(data);
  assert.deepEqual(
    channels.map((c) => [c.channelId, c.name, c.thumbnail]),
    [
      ['UCa', 'Alpha', 'https://yt3.example/a.jpg'],
      ['UCb', 'Beta', undefined],
    ],
  );
  assert.ok(continuation?.startsWith('SUBTOKEN'));
});

test('channel-page lockups: views with a play icon and no channel name', () => {
  const data = {
    contents: [
      {
        lockupViewModel: {
          contentId: 'cv1',
          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          metadata: {
            lockupMetadataViewModel: {
              title: { content: 'T' },
              metadata: {
                contentMetadataViewModel: {
                  metadataRows: [
                    {
                      metadataParts: [
                        { text: { content: '1.3m' }, leadingIcon: { name: 'PLAY_ARROW_OUTLINED' } },
                        { text: { content: '2 days ago' } },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
      },
      cont('FIRST'.padEnd(30, 'a')),
      { sidePanel: cont('SECOND'.padEnd(30, 'b')) },
    ],
  };
  const page = parseHistory(data);
  assert.equal(page.items[0].channelName, undefined);
  assert.equal(page.items[0].viewCountText, '1.3m views');
  assert.equal(page.items[0].publishedText, '2 days ago');
  assert.ok(page.continuation?.startsWith('FIRST'));
});

test('reads how far you watched from the resume bar', () => {
  const data = {
    contents: [
      {
        videoRenderer: {
          videoId: 'p1',
          title: { simpleText: 'A' },
          thumbnailOverlays: [{ thumbnailOverlayResumePlaybackRenderer: { percentDurationWatched: 47 } }],
        },
      },
      {
        lockupViewModel: {
          contentId: 'p2',
          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          contentImage: {
            thumbnailViewModel: {
              overlays: [
                {
                  thumbnailBottomOverlayViewModel: {
                    progressBar: { thumbnailOverlayProgressBarViewModel: { startPercent: 100 } },
                  },
                },
              ],
            },
          },
        },
      },
      { videoRenderer: { videoId: 'p3', title: { simpleText: 'C' } } },
    ],
  };
  assert.deepEqual(
    parseHistory(data).items.map((i) => i.progressPercent),
    [47, 100, undefined],
  );
});
