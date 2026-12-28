// Dev builds only (npm run dev): when a rebuild writes a new dist/dev-reload.txt,
// the extension reloads itself, then reopens the Tubarium page if it was open.
// A temporary add-on reads its files straight from dist/, so the fetch sees each rebuild.

declare const __DEV__: boolean;

const STAMP_URL = browser.runtime.getURL('dev-reload.txt');
const APP_URL = browser.runtime.getURL('app.html');

async function readStamp(): Promise<string | undefined> {
  try {
    return await (await fetch(STAMP_URL, { cache: 'no-store' })).text();
  } catch {
    return undefined;
  }
}

export async function setupDevReload(): Promise<void> {
  if (!__DEV__) {
    return;
  }
  const { devReopen } = await browser.storage.local.get('devReopen');
  if (devReopen) {
    await browser.storage.local.remove('devReopen');
    await browser.tabs.create({ url: APP_URL, active: true });
  }
  const first = await readStamp();
  const check = async () => {
    const now = await readStamp();
    if (!now || now === first) {
      return;
    }
    const open = await browser.tabs.query({ url: APP_URL });
    if (open.length) {
      await browser.storage.local.set({ devReopen: true });
    }
    console.log('[Tubarium] rebuilt, reloading');
    browser.runtime.reload();
  };
  setInterval(() => void check(), 1000);
}
