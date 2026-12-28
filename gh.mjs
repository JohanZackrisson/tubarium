// What github.mjs and publish.mjs both need to know about Tubarium's releases on GitHub.
import { execFileSync } from 'node:child_process';

export const REPO = 'JohanZackrisson/tubarium';
export const tagOf = (version) => `v${version}`;
/** The add-on's file on a GitHub release. Mozilla's signed copy is only on Mozilla's site. */
export const assetOf = (version) => `tubarium-${version}-unsigned.zip`;

/** Runs a command and returns what it prints. */
export function run(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    if (e.code === 'ENOENT') {
      throw new Error(`The command "${cmd}" isn't installed.`, { cause: e });
    }
    throw new Error(`"${cmd} ${args.slice(0, 2).join(' ')}" failed: ${(e.stderr || e.message).trim()}`, { cause: e });
  }
}

/** The GitHub release of a version, or nothing if there is none. A draft doesn't count. */
export function findRelease(version) {
  try {
    const release = JSON.parse(run('gh', ['api', `repos/${REPO}/releases/tags/${tagOf(version)}`]));
    return { url: release.html_url, files: release.assets.map((a) => a.name) };
  } catch (e) {
    if (e.message.includes('HTTP 404')) {
      return undefined;
    }
    throw e;
  }
}
