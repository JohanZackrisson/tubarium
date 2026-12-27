// npm run publish: builds a new version and uploads it to Mozilla's public add-on site.
//
//   npm run publish            the current version if Mozilla doesn't have it yet, else the next small one
//   npm run publish minor      next feature version; major, or a number like 0.17.0, works too
//
// The API keys come from the file .secret (see the README), or from WEB_EXT_API_KEY and WEB_EXT_API_SECRET.
import { spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { currentVersion, nextVersion } from './version.mjs';

const root = import.meta.dirname;
// AMO_BASE_URL is for testing against a stand-in.
const API = process.env.AMO_BASE_URL ?? 'https://addons.mozilla.org/api/v5/';
const KEY_PAGE = 'https://addons.mozilla.org/developers/addon/api/key/';
const HUB = 'https://addons.mozilla.org/developers/addons';
const ADDON_ID = JSON.parse(readFileSync(join(root, 'static/manifest.json'), 'utf8')).browser_specific_settings.gecko.id;

/** The keys, from the environment or from .secret, which git ignores. */
function readKeys() {
  let from = process.env;
  if (!from.WEB_EXT_API_KEY || !from.WEB_EXT_API_SECRET) {
    const file = join(root, '.secret');
    from = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  }
  const { WEB_EXT_API_KEY: key, WEB_EXT_API_SECRET: secret } = from;
  if (key && secret) return { key, secret };
  throw new Error(`Mozilla's API keys are missing. Create them at ${KEY_PAGE} and put them in the file .secret in this folder, as two lines:
  WEB_EXT_API_KEY=<the JWT issuer>
  WEB_EXT_API_SECRET=<the JWT secret>`);
}

function token({ key, secret }) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ iss: key, jti: randomUUID(), iat: now, exp: now + 60 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/** Every version Mozilla has of Tubarium. */
async function mozillaVersions(keys) {
  const found = [];
  let url = new URL(`addons/addon/${encodeURIComponent(ADDON_ID)}/versions/?filter=all_with_unlisted&page_size=50`, API).href;
  while (url) {
    if (new URL(url).origin !== new URL(API).origin) throw new Error('Unexpected address from Mozilla.');
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `JWT ${token(keys)}` } });
    } catch (e) {
      throw new Error(`Couldn't reach Mozilla's site (${e.cause?.code ?? e.message}).`);
    }
    if (res.status === 401) throw new Error(`Mozilla refused the API keys. Check .secret, or create new ones at ${KEY_PAGE}`);
    if (res.status === 403) throw new Error(`These keys belong to a Mozilla account that doesn't own Tubarium (${ADDON_ID}).`);
    if (res.status === 404) throw new Error(`Mozilla doesn't have Tubarium (${ADDON_ID}) yet. Submit the first version at ${HUB}, using the files from npm run release.`);
    if (!res.ok) throw new Error(`Mozilla's site answered ${res.status}. Try again later.`);
    const page = await res.json();
    found.push(...page.results.map((v) => v.version));
    url = page.next;
  }
  return found;
}

async function publish() {
  const wants = process.argv.slice(2);
  if (wants.length > 1) throw new Error(`Expected one version, got: ${wants.join(' ')}`);
  const webExt = join(root, 'node_modules/web-ext/bin/web-ext.js');
  if (!existsSync(webExt)) throw new Error('The build tools are missing. Run npm ci first.');

  const current = currentVersion();
  if (wants[0]) nextVersion(current, wants[0]); // Complain about a typo before anything else.
  const keys = readKeys();
  const versions = await mozillaVersions(keys);
  const version = nextVersion(current, wants[0] ?? (versions.includes(current) ? 'patch' : current));
  if (versions.includes(version)) throw new Error(`Mozilla already has ${version}, and takes each version only once.`);

  const built = spawnSync(process.execPath, ['release.mjs', version, '--for-publish'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  if (built.status !== 0) throw new Error('The new version could not be built; see above.');

  const input = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await input.question(`\nUpload Tubarium ${version} to Mozilla, for everyone to install? [y/N] `);
  input.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log(`\nNot uploaded. The files are in release/${version}/, and npm run publish will offer ${version} again.`);
    return;
  }

  const source = `release/${version}/tubarium-${version}-source.zip`;
  const sent = spawnSync(process.execPath, [
    webExt, 'sign', '--source-dir', 'dist', '--artifacts-dir', `release/${version}`, '--channel', 'listed',
    '--upload-source-code', source, '--approval-timeout', '0', '--amo-base-url', API, '--no-input', '--no-config-discovery',
  ], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, WEB_EXT_API_KEY: keys.key, WEB_EXT_API_SECRET: keys.secret } });
  if (sent.status !== 0) {
    const now = await mozillaVersions(keys).catch(() => undefined);
    if (now?.includes(version)) throw new Error(`Mozilla has ${version}, but the source code didn't get there. Open that version at ${HUB} and upload ${source}.`);
    throw new Error(`The upload failed; see above. ${now ? `Mozilla doesn't have ${version}, so you can run this again.` : `Check at ${HUB} whether ${version} is there.`}`);
  }

  console.log(`
Done. Mozilla has Tubarium ${version} and will email you about the review.

Save the new version on GitHub:
  git commit -am "Tubarium v${version}" && git push
  (git add any new files first; -a only takes files git already knows.)`);
}

try {
  await publish();
} catch (e) {
  console.error(`\nStopped: ${e.message}`);
  process.exitCode = 1;
}
