// The version rules that release.mjs and publish.mjs share.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const currentVersion = () =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'static/manifest.json'), 'utf8')).version;

/** `want` is patch, minor, major, or an exact version that isn't older than `current`. */
export function nextVersion(current, want) {
  const now = current.split('.').map(Number);
  if (want === 'major') {
    return `${now[0] + 1}.0.0`;
  }
  if (want === 'minor') {
    return `${now[0]}.${now[1] + 1}.0`;
  }
  if (want === 'patch') {
    return `${now[0]}.${now[1]}.${now[2] + 1}`;
  }
  if (!/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(want)) {
    throw new Error(`"${want}" isn't a version. Use patch, minor, major, or a number like 1.2.3.`);
  }
  const wanted = want.split('.').map(Number);
  const i = wanted.findIndex((n, k) => n !== now[k]);
  if (i >= 0 && wanted[i] < now[i]) {
    throw new Error(`${want} is older than the current version, ${current}.`);
  }
  return want;
}
