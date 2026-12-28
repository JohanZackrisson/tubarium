// Records the exact time you start watching a video in this Firefox.
// A play counts once it has run for a few seconds, once per video per page view.
import type { Message, WatchEvent } from './messages.ts';

const COUNT_AFTER_MS = 5000;

function currentVideo(): { videoId: string; isShort: boolean } | undefined {
  if (location.pathname === '/watch') {
    const v = new URLSearchParams(location.search).get('v');
    return v ? { videoId: v, isShort: false } : undefined;
  }
  const m = location.pathname.match(/^\/shorts\/([\w-]{6,})/);
  return m ? { videoId: m[1], isShort: true } : undefined;
}

function pageDetails(): Pick<WatchEvent, 'title' | 'channelName' | 'channelId'> {
  const title = document.querySelector('ytd-watch-metadata h1')?.textContent?.trim() || document.title.replace(/ - YouTube$/, '').trim() || undefined;
  const owner = document.querySelector<HTMLAnchorElement>('ytd-watch-metadata ytd-channel-name a, ytd-video-owner-renderer ytd-channel-name a');
  const channelId = document.querySelector<HTMLMetaElement>('meta[itemprop="channelId"]')?.content || owner?.href.match(/\/channel\/(UC[\w-]+)/)?.[1];
  return { title, channelName: owner?.textContent?.trim() || undefined, channelId };
}

export function setupWatchTracking(): void {
  const counted = new Set<string>();
  let pending: { videoId: string; timer: number } | undefined;

  document.addEventListener(
    'playing',
    () => {
      const cur = currentVideo();
      if (!cur || counted.has(cur.videoId) || pending?.videoId === cur.videoId) {
        return;
      }
      if (pending) {
        clearTimeout(pending.timer);
      }
      const startedAt = Date.now();
      pending = {
        videoId: cur.videoId,
        timer: window.setTimeout(() => {
          pending = undefined;
          if (currentVideo()?.videoId !== cur.videoId) {
            return;
          }
          counted.add(cur.videoId);
          const event: WatchEvent = { ...cur, at: startedAt, ...pageDetails() };
          void browser.runtime.sendMessage({ type: 'watched', event } satisfies Message).catch(() => {});
        }, COUNT_AFTER_MS),
      };
    },
    true,
  );

  // Every 10 seconds, and when you pause or leave, save how far you've got.
  // Skipped while an ad plays, since the player then reports the ad's length.
  const lastSent = new Map<string, number>();
  const sendProgress = () => {
    const cur = currentVideo();
    if (!cur || !counted.has(cur.videoId)) {
      return;
    }
    const player = document.querySelector('#movie_player, #shorts-player');
    if (player?.classList.contains('ad-showing')) {
      return;
    }
    const video = player?.querySelector('video') ?? document.querySelector('video');
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) {
      return;
    }
    const percent = Math.round((video.currentTime / video.duration) * 100);
    if (lastSent.get(cur.videoId) === percent) {
      return;
    }
    lastSent.set(cur.videoId, percent);
    void browser.runtime.sendMessage({ type: 'watchProgress', videoId: cur.videoId, percent } satisfies Message).catch(() => {});
  };
  window.setInterval(sendProgress, 10_000);
  document.addEventListener('pause', sendProgress, true);
  document.addEventListener('ended', sendProgress, true);
  window.addEventListener('pagehide', sendProgress);
  document.addEventListener('yt-navigate-start', sendProgress);

  // YouTube is a single-page app: forget the per-view state when you move to another video.
  document.addEventListener('yt-navigate-finish', () => {
    const cur = currentVideo();
    for (const id of counted) {
      if (id !== cur?.videoId) {
        counted.delete(id);
      }
    }
  });
}
