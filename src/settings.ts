// The choices on the Settings page and in the header, stored under "settings".

export interface Settings {
  hideShorts: boolean;
  /** Off: Tubarium asks Nebula nothing and shows nothing from it. */
  useNebula: boolean;
  /** Open a clip on Nebula when it's on both sites. */
  preferNebula: boolean;
}

/** Fills in what isn't stored. "Use Nebula" came later, so whoever has no value for it was using Nebula. */
export function withDefaults(stored: Partial<Settings> | undefined): Settings {
  return { hideShorts: false, useNebula: true, preferNebula: true, ...stored };
}

export async function loadSettings(): Promise<Settings> {
  return withDefaults((await browser.storage.local.get('settings')).settings as Partial<Settings> | undefined);
}

/** Someone new starts without Nebula, since most people don't have it. */
export async function setUpNewInstall(): Promise<void> {
  if (!Object.keys(await browser.storage.local.get(null)).length) {
    await browser.storage.local.set({ settings: { useNebula: false } satisfies Partial<Settings> });
  }
}
