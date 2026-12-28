import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { APP_NPM_PACKAGE, APP_REPO, APP_REPO_SLUG, EXIT } from './constants.js';
import { API_TIMEOUT_MS, downloadFile } from './fetch.js';
import { extractTarball } from './fs-install.js';
import { debug, error, info } from './logger.js';
import { downloadNpmPackage, exitFromNpmError } from './npm-pack.js';
import { run } from './process.js';
import { makeTempDir, removeTempDir } from './temp.js';

/**
 * Resolve latest release tag for the app, or null.
 * @returns {Promise<string | null>}
 */
export async function getLatestReleaseTag() {
  const url = `https://api.github.com/repos/${APP_REPO_SLUG}/releases/latest`;
  try {
    const res = await fetch(url, {
      headers: {
        'Accept': 'application/vnd.github+json',
        'User-Agent': '@bermooda/cli',
      },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.tag_name ?? null;
  } catch {
    return null;
  }
}

/**
 * @returns {Promise<boolean>}
 */
async function hasGit() {
  try {
    return (await run('git', ['--version'], { silent: true })) === 0;
  } catch {
    return false;
  }
}

/**
 * Top-level directories of an app checkout that hold build output, caches or
 * local state. A local install never copies them.
 */
const MACHINE_LOCAL_DIRS = new Set([
  '.git',
  '.bermooda',
  '.react-router',
  'artifacts',
  'build',
  'coverage',
]);

/**
 * Copy app source from a local checkout (offline / smoke installs).
 * @param {string} sourceDir
 * @param {string} targetDir
 * @returns {{ sourceRef: string, method: 'local' }}
 */
export function copyLocalApp(sourceDir, targetDir) {
  if (!existsSync(sourceDir)) {
    error(`Local source not found: ${sourceDir}`);
    process.exit(EXIT.USER);
  }
  const pkgPath = join(sourceDir, 'package.json');
  if (!existsSync(pkgPath)) {
    error(`Not a valid app source (missing package.json): ${sourceDir}`);
    process.exit(EXIT.USER);
  }
  mkdirSync(targetDir, { recursive: true });
  cpSync(sourceDir, targetDir, {
    recursive: true,
    filter: (src) => {
      const base = src.slice(sourceDir.length).replace(/^[/\\]/, '');
      if (!base) return true;
      const segments = base.split(/[/\\]/);
      // Skip heavy / machine-local dirs. node_modules at any depth: installed
      // themes and plugins keep their own, which are platform-specific and
      // reinstalled (the shop loads extensions from source with them).
      if (
        segments.includes('node_modules') ||
        MACHINE_LOCAL_DIRS.has(segments[0])
      ) {
        return false;
      }
      // Skip SQLite DBs
      if (/\.db(-journal|-wal|-shm)?$/i.test(base)) return false;
      if (base === '.env' || base.startsWith('.env.')) return false;
      return true;
    },
  });
  return { sourceRef: `local:${sourceDir}`, method: 'local' };
}

/**
 * Download the published shop package from npm into targetDir.
 * @param {string} targetDir
 * @param {string} [version]  npm version / dist-tag (default: latest)
 * @returns {Promise<{ sourceRef: string, method: 'npm' }>}
 */
export async function downloadAppFromNpm(targetDir, version = 'latest') {
  const spec = `${APP_NPM_PACKAGE}@${version}`;
  info(`Downloading ${spec} from npm…`);
  let packed;
  try {
    packed = await downloadNpmPackage(spec);
  } catch (err) {
    exitFromNpmError(
      err,
      'Pass --ref <tag|branch> to install from GitHub, or --source <path>.'
    );
  }

  try {
    copyDownloadedApp(packed.sourceDir, targetDir);
    const resolved =
      typeof packed.packageJson?.version === 'string'
        ? packed.packageJson.version
        : version;
    return {
      sourceRef: `${APP_NPM_PACKAGE}@${resolved}`,
      method: 'npm',
    };
  } finally {
    removeTempDir(packed.cleanup);
  }
}

/**
 * Download app source into a temporary directory (for non-git shop updates).
 * @param {{ ref?: string }} opts
 * @returns {Promise<{ extractDir: string, sourceRef: string, method: 'git' | 'tarball' | 'npm', cleanup: () => void }>}
 */
export async function downloadAppToTemp({ ref } = {}) {
  const tmp = makeTempDir('update');
  const extractDir = join(tmp, 'app');
  const result = await downloadApp({ targetDir: extractDir, ref });
  return {
    extractDir,
    sourceRef: result.sourceRef,
    method: result.method,
    cleanup: () => removeTempDir(tmp),
  };
}

/**
 * Copy a complete download into the target. Files already there stay (`install
 * --force`), and so does a git repository of their own.
 * @param {string} sourceDir
 * @param {string} targetDir
 */
function copyDownloadedApp(sourceDir, targetDir) {
  const gitDir = join(sourceDir, '.git');
  const keepGit = existsSync(join(targetDir, '.git'));
  cpSync(sourceDir, targetDir, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => !(keepGit && src === gitDir),
  });
}

/**
 * Download app source into targetDir.
 *
 * Default (no `ref`): published npm package `bermooda@latest`.
 * With `ref`: prefers git clone when git is available; falls back to GitHub archive tarball.
 * Pass `source` for a local app checkout (no network).
 *
 * @param {{ targetDir: string, ref?: string, source?: string }} opts
 * @returns {Promise<{ sourceRef: string, method: 'git' | 'tarball' | 'local' | 'npm' }>}
 */
export async function downloadApp({ targetDir, ref, source }) {
  if (source) {
    info(`Copying local app source from ${source}…`);
    return copyLocalApp(source, targetDir);
  }

  if (!ref) {
    return downloadAppFromNpm(targetDir);
  }

  const resolvedRef = ref;

  const tmp = makeTempDir('app');

  if (await hasGit()) {
    info(`Cloning ${APP_REPO_SLUG}@${resolvedRef}…`);
    const cloneDir = join(tmp, 'clone');
    const code = await run('git', [
      'clone',
      '--depth',
      '1',
      '--branch',
      resolvedRef,
      APP_REPO,
      cloneDir,
    ]);
    if (code === 0) {
      copyDownloadedApp(cloneDir, targetDir);
      removeTempDir(tmp);
      return { sourceRef: resolvedRef, method: 'git' };
    }
    debug(`git clone --branch ${resolvedRef} failed; trying tarball`);
  }

  // Prefer tags path when ref looks like a version; else heads
  const archiveCandidates = [
    `refs/tags/${resolvedRef}`,
    `refs/heads/${resolvedRef}`,
  ];

  let lastStatus = 0;
  for (const archivePath of archiveCandidates) {
    const tarballUrl = `https://github.com/${APP_REPO_SLUG}/archive/${archivePath}.tar.gz`;
    info(`Downloading ${tarballUrl}…`);
    const tarball = join(tmp, 'app.tar.gz');
    const { ok, status } = await downloadFile(tarballUrl, tarball);
    lastStatus = status;
    if (!ok) continue;

    const unpacked = await extractTarball(tarball, join(tmp, 'extract'));
    if (!existsSync(join(unpacked, 'package.json'))) {
      error('Unexpected tarball layout');
      process.exit(EXIT.NETWORK);
    }
    copyDownloadedApp(unpacked, targetDir);
    removeTempDir(tmp);
    return { sourceRef: resolvedRef, method: 'tarball' };
  }

  error(
    `Failed to download app source (last HTTP ${lastStatus}). Check network or pass --ref.`
  );
  process.exit(EXIT.NETWORK);
}
