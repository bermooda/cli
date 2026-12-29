import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { BERMOODA_DIR, PROJECT_JSON } from './constants.js';
import { assertInside, movePath } from './fs-install.js';
import { debug, info, warn } from './logger.js';
import {
  getCliVersion,
  mergeDependencies,
  readPackageJson,
} from './package-json.js';

/**
 * Core paths copied from a new app release into a non-git shop.
 * User data and secrets are never in this list.
 */
export const UPDATE_CORE_PATHS = [
  'app/core',
  'app/routes',
  'app/routes.js',
  'app/components',
  'app/libs',
  'app/emails',
  'app/hooks',
  'app/ui',
  'app/utils',
  'app/styles',
  'app/test',
  'app/root.jsx',
  'app/entry.server.jsx',
  'app/assets.server.js',
  'app/router.js',
  'app/config.js',
  'app/test-setup.js',
  'db/migrations',
  'db/seed',
  'db/seed.js',
  'drizzle.config.js',
  'prisma/schema.prisma',
  'prisma/migrations',
  'prisma/seed.js',
  'prisma.config.js',
  'scripts',
  'public',
  'package.json',
  'package-lock.json',
  'server.js',
  'react-router.config.js',
  'vite.config.js',
  'vitest.config.js',
  'tsconfig.json',
  'jsconfig.json',
  'Dockerfile',
  'fly.toml',
  'LICENSE',
];

/**
 * Core paths that releases dropped: the React Router app, React, Vite and
 * Prisma (bermooda 0.14). An update deletes them from the shop when the
 * release no longer has them, so stale core files do not linger. Other core
 * paths missing from a release are left alone. The `prisma/` folder itself
 * stays: older shops keep their SQLite files there.
 */
export const UPDATE_REMOVED_PATHS = [
  'app/root.jsx',
  'app/entry.server.jsx',
  'app/components',
  'app/hooks',
  'react-router.config.js',
  'vite.config.js',
  'jsconfig.json',
  'prisma/schema.prisma',
  'prisma/migrations',
  'prisma/seed.js',
  'prisma.config.js',
];

/**
 * Paths that must never be overwritten by tarball merge.
 */
export const UPDATE_PRESERVE = [
  '.env',
  '.env.local',
  '.bermooda',
  'node_modules',
  'build',
  '.git',
];

/**
 * Merge a release into a shop. The release is first copied next to the shop's
 * files, and only then swapped in: a copy that fails (disk full, a file that
 * can't be read) leaves the shop as it was.
 *
 * @param {string} shopRoot
 * @param {string} releaseRoot
 * @param {{ sourceRef: string, dryRun?: boolean }} opts
 * @returns {{ copied: string[], skipped: string[], removed: string[], preservedPlugins: string[], preservedThemes: string[] }}
 */
export function mergeAppRelease(shopRoot, releaseRoot, opts) {
  const dryRun = Boolean(opts.dryRun);
  const copied = UPDATE_CORE_PATHS.filter((rel) =>
    existsSync(join(releaseRoot, rel))
  );
  const skipped = UPDATE_CORE_PATHS.filter((rel) => !copied.includes(rel));
  const removed = [];

  // Bundled plugins/themes are replaced; user-only packages stay
  const plugins = compareExtensionDirs(shopRoot, releaseRoot, 'app/plugins');
  const themes = compareExtensionDirs(shopRoot, releaseRoot, 'app/themes');

  if (!dryRun) {
    const shopPkg = readPackageJson(shopRoot);
    replacePaths(shopRoot, releaseRoot, [
      ...copied,
      ...plugins.bundled,
      ...themes.bundled,
    ]);
    keepExtensionDependencies(shopRoot, shopPkg?.dependencies ?? {});
  }

  for (const rel of UPDATE_REMOVED_PATHS) {
    const to = join(shopRoot, rel);
    if (existsSync(join(releaseRoot, rel)) || !existsSync(to)) continue;
    assertInside(shopRoot, to);
    if (!dryRun) rmSync(to, { recursive: true, force: true });
    removed.push(rel);
    debug(`remove: ${rel}`);
  }

  // Never touch the SQLite files under db/ or prisma/
  if (!dryRun) {
    updateProjectMeta(shopRoot, opts.sourceRef);
  }

  info(
    `Merged ${copied.length} core path(s); removed ${removed.length}; preserved plugins=[${plugins.preserved.join(', ') || 'none'}] themes=[${themes.preserved.join(', ') || 'none'}]`
  );

  return {
    copied,
    skipped,
    removed,
    preservedPlugins: plugins.preserved,
    preservedThemes: themes.preserved,
  };
}

/**
 * Replace paths of the shop with the release's.
 * @param {string} shopRoot
 * @param {string} releaseRoot
 * @param {string[]} paths Relative paths that exist in the release
 */
function replacePaths(shopRoot, releaseRoot, paths) {
  mkdirSync(join(shopRoot, BERMOODA_DIR), { recursive: true });
  const staging = mkdtempSync(join(shopRoot, BERMOODA_DIR, 'update-'));
  try {
    for (const rel of paths) {
      assertInside(shopRoot, join(shopRoot, rel));
      cpSync(join(releaseRoot, rel), join(staging, rel), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
    for (const rel of paths) {
      const to = join(shopRoot, rel);
      rmSync(to, { recursive: true, force: true });
      movePath(join(staging, rel), to);
      debug(`merge: ${rel}`);
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * `plugin add` and `theme add` put the packages an extension needs from the
 * shop into the shop's package.json. The release brings its own package.json,
 * so add the ones that installed extensions still need, or `npm install` would
 * remove them.
 * @param {string} shopRoot
 * @param {Record<string, string>} previous Dependencies before the update
 */
function keepExtensionDependencies(shopRoot, previous) {
  const current = readPackageJson(shopRoot)?.dependencies ?? {};
  /** @type {Record<string, string>} */
  const missing = {};
  for (const relDir of ['app/plugins', 'app/themes']) {
    for (const id of listDirNames(join(shopRoot, relDir))) {
      const pkg = readPackageJson(join(shopRoot, relDir, id));
      const needed = {
        ...pkg?.peerDependencies,
        ...pkg?.bermooda?.dependencies,
      };
      for (const name of Object.keys(needed)) {
        if (previous[name] && !current[name]) missing[name] = previous[name];
      }
    }
  }
  const names = Object.keys(missing);
  if (names.length === 0) return;
  mergeDependencies(shopRoot, missing);
  info(`Kept dependencies of installed extensions: ${names.join(', ')}`);
}

/**
 * Compare the packages in the release and in the shop.
 * @param {string} shopRoot
 * @param {string} releaseRoot
 * @param {string} relDir e.g. app/plugins
 * @returns {{ bundled: string[], preserved: string[] }} relative paths of the
 *   packages in the release, and ids that exist only in the shop
 */
function compareExtensionDirs(shopRoot, releaseRoot, relDir) {
  const releaseIds = listDirNames(join(releaseRoot, relDir));
  const preserved = listDirNames(join(shopRoot, relDir)).filter(
    (id) => !releaseIds.includes(id)
  );
  if (preserved.length) {
    warn(
      `Preserved shop-only packages under ${relDir}: ${preserved.join(', ')}`
    );
  }
  return { bundled: releaseIds.map((id) => `${relDir}/${id}`), preserved };
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function listDirNames(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => {
    if (name.startsWith('.')) return false;
    try {
      return statSync(join(dir, name)).isDirectory();
    } catch {
      return false;
    }
  });
}

/**
 * @param {string} shopRoot
 * @param {string} sourceRef
 */
function updateProjectMeta(shopRoot, sourceRef) {
  const path = join(shopRoot, PROJECT_JSON);
  let meta = {};
  if (existsSync(path)) {
    try {
      meta = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      meta = {};
    }
  }
  meta.sourceRef = sourceRef;
  meta.updatedAt = new Date().toISOString();
  meta.cliVersion = getCliVersion();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
}

/**
 * Resolve a path and ensure it cannot escape shopRoot (defense in depth).
 * @param {string} shopRoot
 * @param {string} candidate
 */
export function safeShopPath(shopRoot, candidate) {
  const base = resolve(shopRoot) + sep;
  const target = resolve(shopRoot, candidate);
  if (target !== resolve(shopRoot) && !target.startsWith(base)) {
    throw new Error(`Path escapes shop root: ${candidate}`);
  }
  return target;
}

/**
 * Relative path helper for tests.
 * @param {string} from
 * @param {string} to
 */
export function relPath(from, to) {
  return relative(from, to);
}
