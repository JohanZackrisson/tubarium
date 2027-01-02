// npm run publish: uploads the current version to Mozilla's public add-on site.
//
// GitHub runs this by itself after each release (.github/workflows/release.yml), with --yes, which asks nothing.
//
// It comes last: npm run release makes the version, and npm run github releases it on GitHub. This stops if GitHub
// doesn't have the version yet, or if what it builds here isn't the same add-on as the one on GitHub.
//
// The API keys come from the Mac's Keychain. The first time, it asks for them and saves them there. If WEB_EXT_API_KEY
// and WEB_EXT_API_SECRET are set, it uses those instead. The keys are never in a file or on a command line.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { assetOf, findRelease, REPO, run, tagOf } from './gh.mjs';
import { currentVersion } from './version.mjs';

const root = import.meta.dirname;
// AMO_BASE_URL is for testing against a stand-in, which gets a Keychain entry of its own.
const API = process.env.AMO_BASE_URL ?? 'https://addons.mozilla.org/api/v5/';
const KEYCHAIN = ['-a', 'web-ext', '-s', `Tubarium: ${new URL(API).host}`];
const KEY_PAGE = 'https://addons.mozilla.org/developers/addon/api/key/';
const HUB = 'https://addons.mozilla.org/developers/addons';
const ADDON_ID = JSON.parse(readFileSync(join(root, 'static/manifest.json'), 'utf8')).browser_specific_settings.gecko
  .id;

const yes = process.argv.includes('--yes');

// ---------- Questions ----------

let hidden = false;
const screen = new Writable({
  write: (chunk, _, done) => {
    if (!hidden) {
      process.stdout.write(chunk);
    }
    done();
  },
});
const input = createInterface({ input: process.stdin, output: screen, terminal: !!process.stdin.isTTY });
input.on('SIGINT', () => { console.log('\n\nStopped. Nothing was uploaded.'); process.exit(130); });
const lines = input[Symbol.asyncIterator]();

async function ask(question, secret = false) {
  process.stdout.write(question);
  hidden = secret;
  const { value, done } = await lines.next();
  hidden = false;
  if (secret) {
    console.log();
  }
  if (done) {
    throw new Error('No answer was given.');
  }
  return value.trim();
}

// ---------- Keys ----------

function savedKeys() {
  if (process.platform !== 'darwin') {
    return;
  }
  try {
    const saved = execFileSync('security', ['find-generic-password', ...KEYCHAIN, '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const [key, secret] = saved.trim().split(' ');
    return key && secret ? { key, secret } : undefined;
  } catch {
    return undefined; // Not saved yet, or you didn't allow it.
  }
}

function saveKeys({ key, secret }) {
  if (process.platform !== 'darwin') {
    return;
  }
  // Through stdin, because other programs can see a command's arguments.
  const command = ['add-generic-password', '-U', ...KEYCHAIN, '-w', `${key} ${secret}`].map((a) => `"${a}"`).join(' ');
  spawnSync('security', ['-i'], { input: `${command}\n`, stdio: ['pipe', 'ignore', 'ignore'] });
  const saved = savedKeys();
  console.log(
    saved?.key === key && saved.secret === secret
      ? 'Saved the keys in your Keychain.\n'
      : "Couldn't save the keys in your Keychain, so you'll be asked again next time.\n",
  );
}

/** Keys that Mozilla accepts, and the versions it has. */
async function signIn() {
  const { WEB_EXT_API_KEY, WEB_EXT_API_SECRET } = process.env;
  if (WEB_EXT_API_KEY && WEB_EXT_API_SECRET) {
    const keys = { key: WEB_EXT_API_KEY, secret: WEB_EXT_API_SECRET };
    const versions = await mozillaVersions(keys);
    if (!versions) {
      throw new Error('Mozilla refused the keys in WEB_EXT_API_KEY and WEB_EXT_API_SECRET.');
    }
    return { keys, versions };
  }
  if (yes) {
    throw new Error(
      "Mozilla's API keys are missing. On GitHub, save them as the repository secrets WEB_EXT_API_KEY and " +
      'WEB_EXT_API_SECRET, and run this job again.',
    );
  }
  const saved = savedKeys();
  if (saved) {
    const versions = await mozillaVersions(saved);
    if (versions) {
      return { keys: saved, versions };
    }
    console.log('Mozilla no longer accepts the keys in your Keychain.');
  }
  console.log(`Mozilla's API keys are needed. Get them at ${KEY_PAGE}\nNothing shows while you paste.`);
  const keys = { key: await ask('JWT issuer: ', true), secret: await ask('JWT secret: ', true) };
  if (!/^[\w:.-]+$/.test(keys.key) || !/^[\w.-]+$/.test(keys.secret)) {
    throw new Error("Those don't look like Mozilla's API keys.");
  }
  const versions = await mozillaVersions(keys);
  if (!versions) {
    throw new Error('Mozilla refused those keys.');
  }
  saveKeys(keys);
  return { keys, versions };
}

// ---------- Mozilla ----------

function token({ key, secret }) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: key, jti: randomUUID(), iat: now, exp: now + 60 };
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/** Every version Mozilla has of Tubarium, or nothing if it refuses the keys. */
async function mozillaVersions(keys) {
  const found = [];
  let url = new URL(`addons/addon/${encodeURIComponent(ADDON_ID)}/versions/?filter=all_with_unlisted&page_size=50`, API)
    .href;
  while (url) {
    if (new URL(url).origin !== new URL(API).origin) {
      throw new Error('Unexpected address from Mozilla.');
    }
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `JWT ${token(keys)}` } });
    } catch (e) {
      throw new Error(`Couldn't reach Mozilla's site (${e.cause?.code ?? e.message}).`, { cause: e });
    }
    if (res.status === 401) {
      return undefined;
    }
    if (res.status === 403) {
      throw new Error(`These keys belong to a Mozilla account that doesn't own Tubarium (${ADDON_ID}).`);
    }
    if (res.status === 404) {
      throw new Error(
        `Mozilla doesn't have Tubarium (${ADDON_ID}) yet. ` +
        `Submit the first version at ${HUB}, using the files from npm run release.`,
      );
    }
    if (!res.ok) {
      throw new Error(`Mozilla's site answered ${res.status}. Try again later.`);
    }
    const page = await res.json();
    found.push(...page.results.map((v) => v.version));
    url = page.next;
  }
  return found;
}

// ---------- GitHub ----------

/** Stops unless this version is released on GitHub, with the add-on's file. */
function requireRelease(version) {
  const release = findRelease(version);
  if (!release) {
    throw new Error(
      `${version} isn't released on GitHub yet, and that comes first. Run npm run github, then this again.`,
    );
  }
  if (!release.files.includes(assetOf(version))) {
    throw new Error(`The GitHub release has no ${assetOf(version)} to compare with: ${release.url}`);
  }
}

/** Stops unless the add-on in dist/ is the same as the one on GitHub. */
function requireSameAddon(version) {
  const work = mkdtempSync(join(tmpdir(), 'tubarium-publish-'));
  try {
    run('gh', ['release', 'download', tagOf(version), '--repo', REPO, '--pattern', assetOf(version), '--dir', work]);
    run('unzip', ['-q', join(work, assetOf(version)), '-d', join(work, 'addon')]);
    const folders = [join(work, 'addon'), join(root, 'dist')];
    const { status, stdout } = spawnSync('diff', ['-rq', ...folders], { encoding: 'utf8' });
    if (status !== 0) {
      throw new Error(
        `The add-on built here isn't the same as ${version} on GitHub:\n${stdout}\n` +
        'Start a new version with npm run release, and release that on GitHub first.',
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ---------- Publish ----------

async function publish() {
  if (process.argv.slice(2).some((a) => a !== '--yes')) {
    throw new Error('This uploads the current version. To start a new one, use npm run release.');
  }
  const webExt = join(root, 'node_modules/web-ext/bin/web-ext.js');
  if (!existsSync(webExt)) {
    throw new Error('The build tools are missing. Run npm ci first.');
  }

  const version = currentVersion();
  requireRelease(version);
  const { keys, versions } = await signIn();
  if (versions.includes(version)) {
    throw new Error(`Mozilla already has ${version}. To start a new version, use npm run release.`);
  }

  const built = spawnSync(process.execPath, ['release.mjs', version, '--for-publish'], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    // The build runs other people's tools, which have no need for the keys.
    env: { ...process.env, WEB_EXT_API_KEY: undefined, WEB_EXT_API_SECRET: undefined, GH_TOKEN: undefined },
  });
  if (built.status !== 0) {
    throw new Error('The version could not be built; see above.');
  }
  requireSameAddon(version);

  const answer = yes
    ? 'y'
    : await ask(`\nUpload Tubarium ${version} to Mozilla, for everyone to install? [y/N] `);
  if (!/^y(es)?$/i.test(answer)) {
    console.log(
      `\nNot uploaded. The files are in release/${version}/, and npm run publish will offer ${version} again.`,
    );
    return;
  }

  const source = `release/${version}/tubarium-${version}-source.zip`;
  const sent = spawnSync(
    process.execPath,
    [
      webExt,
      'sign',
      '--source-dir',
      'dist',
      '--artifacts-dir',
      `release/${version}`,
      '--channel',
      'listed',
      '--upload-source-code',
      source,
      '--approval-timeout',
      '0',
      '--amo-base-url',
      API,
      '--no-input',
      '--no-config-discovery',
    ],
    {
      cwd: root,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, WEB_EXT_API_KEY: keys.key, WEB_EXT_API_SECRET: keys.secret },
    },
  );
  if (sent.status !== 0) {
    let now;
    try {
      now = await mozillaVersions(keys);
    } catch {
      // Mozilla's site can't be reached, so the message below says to check there.
    }
    if (now?.includes(version)) {
      throw new Error(
        `Mozilla has ${version}, but the source code didn't get there. ` +
        `Open that version at ${HUB} and upload ${source}.`,
      );
    }
    throw new Error(
      `The upload failed; see above. ` +
      (now
        ? `Mozilla doesn't have ${version}, so you can run this again.`
        : `Check at ${HUB} whether ${version} is there.`),
    );
  }

  console.log(`\nDone. Mozilla has Tubarium ${version} and will email you about the review.`);
}

try {
  await publish();
} catch (e) {
  console.error(`\nStopped: ${e.message}`);
  process.exitCode = 1;
} finally {
  input.close();
}
