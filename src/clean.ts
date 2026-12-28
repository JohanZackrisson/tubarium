// "Clean mode" for youtube.com watch pages opened from Tubarium
// (their URL carries byt=1). Hides recommendations, comments, Shorts shelves,
// end-screen cards and the site chrome, leaving the player, title and description.
// It sticks for the rest of that tab's life, so the tab stays clean if you keep using it.

const FLAG = 'betterYoutubeClean';

// In theater mode YouTube moves the live chat out of #secondary into
// #panels-full-bleed-container, next to the player, and pads #columns to match.
const CSS = `
html.byt-clean #masthead-container,
html.byt-clean tp-yt-app-drawer#guide,
html.byt-clean ytd-mini-guide-renderer,
html.byt-clean #secondary,
html.byt-clean #related,
html.byt-clean #comments,
html.byt-clean ytd-merch-shelf-renderer,
html.byt-clean ytd-reel-shelf-renderer,
html.byt-clean ytd-rich-shelf-renderer[is-shorts],
html.byt-clean ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-structured-description"]
  ytd-video-description-infocards-section-renderer,
html.byt-clean .ytp-endscreen-content,
html.byt-clean .ytp-ce-element,
html.byt-clean .ytp-pause-overlay,
html.byt-clean .ytp-suggested-action,
html.byt-clean .ytp-autonav-endscreen-countdown-overlay,
html.byt-clean #chat-container,
html.byt-clean #panels-full-bleed-container { display: none !important; }
html.byt-clean ytd-app { --ytd-masthead-height: 0px !important; }
html.byt-clean #page-manager { margin-top: 0 !important; }
html.byt-clean ytd-watch-flexy #columns { max-width: 1280px !important; margin: 0 auto !important; }
html.byt-clean ytd-watch-flexy[fixed-panels] #columns { padding-right: 0 !important; }
html.byt-clean ytd-watch-flexy #primary {
  max-width: none !important; width: 100% !important; padding-top: 16px !important;
}
`;

export function setupCleanMode(): void {
  const params = new URLSearchParams(location.search);
  if (params.get('byt') === '1') {
    sessionStorage.setItem(FLAG, '1');
  }
  if (sessionStorage.getItem(FLAG) !== '1') {
    return;
  }
  const style = document.createElement('style');
  style.textContent = CSS;
  document.documentElement.append(style);
  document.documentElement.classList.add('byt-clean');
}
