// Runs on nebula.tv. Reports what you watch there, so a clip that's also on
// YouTube counts in your history the same way (see track.ts for YouTube).
// Also answers the extension's request to read your Nebula history (nebularead.ts).
import type { Message } from './messages.ts';
import { readNebulaHistory } from './nebularead.ts';

const COUNT_AFTER_MS = 5000;

const currentSlug = (): string | undefined => location.pathname.match(/^\/videos\/([\w-]+)/)?.[1];
const send = (msg: Message) => void browser.runtime.sendMessage(msg).catch(() => {});

browser.runtime.onMessage.addListener((raw: unknown) => {
  const msg = raw as Message;
  if (msg.type === 'readNebulaHistory') {
    return readNebulaHistory(msg.known, msg.full, (n) => send({ type: 'nebulaStatus', text: `Reading your Nebula history… ${n} clips` }));
  }
});

/** The page view whose play has been counted; Nebula is a single-page app, so it resets when the clip changes. */
let counted: string | undefined;
let pending: { slug: string; timer: number } | undefined;
let lastPercent: number | undefined;

/** The main player: the longest video on the page, since previews can be videos too. */
function player(): HTMLVideoElement | undefined {
  return [...document.querySelectorAll('video')].filter((v) => Number.isFinite(v.duration) && v.duration > 0).sort((a, b) => b.duration - a.duration)[0];
}

function sendProgress(): void {
  const slug = currentSlug();
  const video = player();
  if (!slug || slug !== counted || !video) {
    return;
  }
  const percent = Math.round((video.currentTime / video.duration) * 100);
  if (percent === lastPercent) {
    return;
  }
  lastPercent = percent;
  send({ type: 'nebulaProgress', slug, percent, duration: video.duration });
}

document.addEventListener('playing', () => {
  const slug = currentSlug();
  if (!slug || slug === counted || slug === pending?.slug) {
    return;
  }
  if (pending) {
    clearTimeout(pending.timer);
  }
  const at = Date.now();
  pending = {
    slug,
    timer: window.setTimeout(() => {
      pending = undefined;
      const video = player();
      if (currentSlug() !== slug || !video || video.paused) {
        return;
      }
      counted = slug;
      lastPercent = undefined;
      send({ type: 'nebulaWatched', slug, at, duration: video.duration });
    }, COUNT_AFTER_MS),
  };
}, true);

window.setInterval(sendProgress, 10_000);
document.addEventListener('pause', sendProgress, true);
document.addEventListener('ended', sendProgress, true);
window.addEventListener('pagehide', sendProgress);
