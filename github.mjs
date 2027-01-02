// npm run github: releases the current version on GitHub. It comes after npm run release.
// GitHub then uploads the version to Mozilla by itself (.github/workflows/release.yml).
//
// The version has to be committed and on main at GitHub, so that the release holds exactly that code.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { assetOf, findRelease, REPO, run, tagOf } from './gh.mjs';
import { currentVersion } from './version.mjs';

const root = import.meta.dirname;

const installing = (version) => `**Installing**

\`${assetOf(version)}\` isn't signed by Mozilla, so Firefox only loads it temporarily, until you quit: \
go to \`about:debugging#/runtime/this-firefox\`, click **Load Temporary Add-on…** and choose the zip. \
Quitting Firefox can also erase what Tubarium has stored, so save a backup under **Settings** first. \
A permanent install needs the signed version from Mozilla's add-on site.
`;

async function github() {
  if (process.argv.length > 2) {
    throw new Error('This releases the current version. To start a new one, use npm run release.');
  }
  const version = currentVersion();
  const tag = tagOf(version);

  const existing = findRelease(version);
  if (existing) {
    throw new Error(
      `${version} is already on GitHub: ${existing.url}\n` +
      `GitHub uploads it to Mozilla: https://github.com/${REPO}/actions\n` +
      'To start a new version, use npm run release.',
    );
  }
  if (run('git', ['status', '--porcelain'])) {
    throw new Error(`There are changes that aren't committed. Commit and push them first:
  git commit -am "Tubarium ${tag}" && git push
  (git add any new files first; -a only takes files git already knows.)`);
  }
  run('git', ['fetch', '--quiet', 'origin', 'main']);
  const commit = run('git', ['rev-parse', 'HEAD']);
  if (commit !== run('git', ['rev-parse', 'FETCH_HEAD'])) {
    throw new Error(
      "This folder isn't level with main on GitHub. Push or merge your changes, then git switch main && git pull.",
    );
  }
  if (run('git', ['ls-remote', 'origin', `refs/tags/${tag}`])) {
    throw new Error(`GitHub already has a tag ${tag} without a release. Delete it, or start a new version.`);
  }

  const built = spawnSync(process.execPath, ['release.mjs', version, '--for-publish'], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (built.status !== 0) {
    throw new Error('The version could not be built; see above.');
  }

  const input = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await input.question(
    `\nRelease Tubarium ${version} on GitHub, and from there to everyone on Mozilla? [y/N] `,
  );
  input.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log('\nNot released.');
    return;
  }

  const work = mkdtempSync(join(tmpdir(), 'tubarium-github-'));
  try {
    const asset = join(work, assetOf(version));
    const notes = join(work, 'notes.md');
    copyFileSync(join(root, 'release', version, `tubarium-${version}-upload.zip`), asset);
    writeFileSync(notes, installing(version));
    // GitHub adds the list of merged pull requests below the notes.
    const url = run('gh', [
      'release', 'create', tag, asset, '--repo', REPO, '--target', commit, '--title', `Tubarium ${version}`,
      '--notes-file', notes, '--generate-notes', '--latest',
    ]);
    console.log(`
Done: ${url}
You can edit the notes there. GitHub is now uploading it to Mozilla: https://github.com/${REPO}/actions`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  await github();
} catch (e) {
  console.error(`\nStopped: ${e.message}`);
  process.exitCode = 1;
}
