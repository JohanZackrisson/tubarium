// Which preview image to show for a clip, and what to try when it's gone.
// No browser APIs at load time, so the rules can be unit-tested in Node.

/**
 * The image addresses to try for a clip, best first. The stored address can stop working:
 * creators test several thumbnails, and YouTube removes the ones that lose. The plain
 * mqdefault.jpg always follows the clip's current thumbnail.
 */
export function thumbSources(stored: string | undefined, youtubeId: string | undefined): string[] {
  const plain = youtubeId ? `https://i.ytimg.com/vi/${youtubeId}/mqdefault.jpg` : undefined;
  return [...new Set([stored, plain])].filter((s): s is string => !!s);
}

/** For a missing image, YouTube often sends a grey 120×90 stand-in, which loads without an error. */
export function isMissingThumb(src: string, width: number, height: number): boolean {
  return /^https:\/\/i\d*\.ytimg\.com\//.test(src) && width === 120 && height === 90;
}

/** Shows the first address that works. If none does, the image stays an empty tile. */
export function loadThumb(img: HTMLImageElement, sources: string[]): void {
  let at = 0;
  const show = () => {
    if (at < sources.length) {
      img.src = sources[at];
    } else {
      img.removeAttribute('src');
    }
  };
  const next = () => {
    if (at >= sources.length) {
      return;
    }
    at++;
    show();
  };
  img.addEventListener('error', next);
  img.addEventListener('load', () => {
    if (at < sources.length && isMissingThumb(sources[at], img.naturalWidth, img.naturalHeight)) {
      next();
    }
  });
  show();
}
