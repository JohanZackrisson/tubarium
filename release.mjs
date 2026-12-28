// npm run release: makes everything Mozilla asks for when you publish a new version, in release/<version>/.
//
//   npm run release            next small version (0.15.2 -> 0.15.3)
//   npm run release minor      next feature version (0.15.2 -> 0.16.0); major works too
//   npm run release 0.15.2     exactly this version, e.g. to make the files again
//   add -- --no-open to not open the folder and Mozilla's site at the end
//
// It works in a temporary copy, built from the same files as the source zip with the exact tools in
// package-lock.json. If anything fails, your folder is left as it was. It doesn't commit, push or upload:
// npm run publish (publish.mjs) runs this and then uploads the result.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { currentVersion, nextVersion } from './version.mjs';

const HUB = 'https://addons.mozilla.org/developers/addons';
const ICON_SIZES = [32, 64, 128];
const VERSION_FILES = ['package.json', 'package-lock.json', 'static/manifest.json'];

const root = import.meta.dirname;
const work = mkdtempSync(join(tmpdir(), 'tubarium-release-'));

/** Runs a command quietly; its output is shown only if it fails. */
function run(cmd, args, cwd = work) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new Error(`The command "${cmd}" isn't installed.`, { cause: e });
    }
    throw new Error(`"${[cmd, ...args].join(' ')}" failed:\n\n${e.stdout ?? ''}${e.stderr ?? ''}`, { cause: e });
  }
}

function step(text, job) {
  process.stdout.write(`${text}… `);
  const result = job();
  console.log('ok');
  return result;
}

function release() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new Error(`This needs Node 22.13 or newer; you have ${process.version}.`);
  }
  const args = process.argv.slice(2);
  const wants = args.filter((a) => !a.startsWith('--'));
  if (wants.length > 1) {
    throw new Error(`Expected one version, got: ${wants.join(' ')}`);
  }
  const current = currentVersion();
  const version = nextVersion(current, wants[0] ?? 'patch');
  console.log(`Tubarium ${current} -> ${version}\n`);

  // Everything git would track, including edits you haven't committed yet.
  const files = run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root)
    .split('\0').filter((f) => f && existsSync(join(root, f)));
  if (files.includes('.secret')) {
    throw new Error(
      "Git doesn't ignore .secret, so your API keys would end up in the source zip. " +
      "Add it to .gitignore, and run git rm --cached .secret if git already tracks it.",
    );
  }
  const extra = run('git', ['ls-files', '--others', '--exclude-standard'], root).trim();
  if (extra) {
    console.log(`These files aren't in git yet, and go into the source zip too:\n${extra}\n`);
  }
  for (const f of files) {
    mkdirSync(dirname(join(work, f)), { recursive: true });
    cpSync(join(root, f), join(work, f));
  }
  run('npm', ['version', version, '--no-git-tag-version', '--allow-same-version']);
  const manifest = join(work, 'static/manifest.json');
  writeFileSync(manifest, readFileSync(manifest, 'utf8').replace(/("version":\s*")[^"]+/, `$1${version}`));

  const out = join(work, 'out');
  const name = `tubarium-${version}`;
  mkdirSync(out);
  // Zipped before anything is installed or built, so it holds only the source.
  step('Zipping the source', () => run('zip', ['-q', '-X', join(out, `${name}-source.zip`), ...files]));
  step('Installing the build tools', () => run('npm', ['ci', '--no-audit', '--no-fund']));
  step('Checking types', () => run('npm', ['run', 'typecheck']));
  step('Running ESLint', () => run('npm', ['run', 'eslint']));
  step('Running the tests', () => run('npm', ['test']));
  step('Building', () => run('npm', ['run', 'build']));
  step("Running Mozilla's checker", () => run('npm', ['run', 'lint', '--', '--warnings-as-errors']));
  step('Zipping the add-on', () =>
    run('npx', [
      'web-ext',
      'build',
      '--source-dir',
      'dist',
      '--artifacts-dir',
      'out',
      '--filename',
      `${name}-upload.zip`,
    ]),
  );
  step('Drawing the icons', () =>
    run(process.execPath, ['icons.mjs', 'static/icons/origami.svg', 'out', ...ICON_SIZES.map(String)]),
  );

  // All good: only now change anything in your folder.
  const target = join(root, 'release', version);
  cpSync(out, target, { recursive: true });
  cpSync(join(work, 'dist'), join(root, 'dist.new'), { recursive: true });
  rmSync(join(root, 'dist'), { recursive: true, force: true });
  renameSync(join(root, 'dist.new'), join(root, 'dist'));
  for (const f of VERSION_FILES) {
    cpSync(join(work, f), join(root, f));
  }

  if (args.includes('--for-publish')) {
    return;
  }
  console.log(`
Done. The files are in release/${version}/:
  ${name}-upload.zip   the add-on
  ${name}-source.zip   for Mozilla's source code question (answer Yes)
  tubarium-icon-*.png          the icon, if the form asks for one

Next:
  1. Open Tubarium at ${HUB} and upload a new version.
  2. Save it on GitHub: git commit -am "Tubarium v${version}" && git push
     (git add any new files first; -a only takes files git already knows.)`);
  if (process.platform === 'darwin' && !args.includes('--no-open')) {
    run('open', [target, HUB], root);
  }
}

try {
  release();
} catch (e) {
  console.error(`\n\nStopped: ${e.message}\n\nNo release was made.`);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
