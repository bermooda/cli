import { rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { EXIT } from './constants.js';
import { contractWarning } from './contract.js';
import { assertEngineCompatible } from './engine.js';
import {
  detectPackageId,
  extractTarball,
  installFromPath,
  undoInstall,
} from './fs-install.js';
import { error, info, warn } from './logger.js';
import {
  buildNpmSpecifier,
  downloadNpmPackage,
  hasEmbeddedVersion,
  isNpmPackageName,
} from './npm-pack.js';
import { mergeDependencies, readPackageJson } from './package-json.js';
import { npm, readTextIfExists, run } from './process.js';
import { loadRegistry, resolvePackageFromRegistry } from './registry.js';
import { makeTempDir, removeTempDir } from './temp.js';

/**
 * @typedef {{
 *   sourceDir: string,
 *   id: string,
 *   cleanup?: string,
 * }} ResolvedExtensionSource
 */

/**
 * Resolve a plugin/theme source from npm (default), registry, or alternate flags.
 * @param {{
 *   kind: 'plugin' | 'theme',
 *   name?: string,
 *   version?: string,
 *   path?: string,
 *   git?: string,
 *   tarball?: string,
 * }} args
 * @returns {Promise<ResolvedExtensionSource>}
 */
export async function resolveExtensionSource(args) {
  const { kind, name, version, path, git, tarball } = args;

  if (path) {
    const sourceDir = resolve(path);
    return {
      sourceDir,
      id: name ?? detectPackageId(sourceDir, kind),
    };
  }

  if (git) {
    const tmp = makeTempDir(`${kind}-git`);
    const sourceDir = join(tmp, 'source');
    const [url, gitRef] = String(git).split('#');
    const gitArgs = ['clone', '--depth', '1'];
    if (gitRef) gitArgs.push('--branch', gitRef);
    gitArgs.push('--', url, sourceDir);
    const code = await run('git', gitArgs);
    if (code !== 0) {
      error(`git clone failed for ${kind}`);
      process.exit(EXIT.NETWORK);
    }
    return {
      sourceDir,
      id: name ?? detectPackageId(sourceDir, kind),
      cleanup: tmp,
    };
  }

  if (tarball) {
    const tmp = makeTempDir(`${kind}-tar`);
    const sourceDir = await extractTarball(tarball, join(tmp, 'source'));
    return {
      sourceDir,
      id: name ?? detectPackageId(sourceDir, kind),
      cleanup: tmp,
    };
  }

  if (!name) {
    error(
      `Usage: bermooda ${kind} add <npm-package> [version]\n` +
        `  Example: bermooda ${kind} add @bermooda/${kind === 'theme' ? 'theme-paper' : 'plugin-subscriptions'}`
    );
    process.exit(EXIT.USER);
  }

  // Default: npm package name (official + third-party)
  if (isNpmPackageName(name)) {
    const spec = buildNpmSpecifier(name, version);
    try {
      const downloaded = await downloadNpmPackage(spec);
      return {
        sourceDir: downloaded.sourceDir,
        id: detectPackageId(downloaded.sourceDir, kind),
        cleanup: downloaded.cleanup,
      };
    } catch (npmErr) {
      // Fall back to the bermooda registry for short ids / display names
      const registryName = hasEmbeddedVersion(name)
        ? stripEmbeddedVersion(name)
        : name;
      const registryVersion = hasEmbeddedVersion(name)
        ? embeddedVersion(name)
        : version;
      let entry;
      try {
        entry = resolvePackageFromRegistry(
          await loadRegistry(),
          kind,
          registryName,
          registryVersion
        );
      } catch {
        error(/** @type {Error} */ (npmErr).message);
        error(
          `Could not resolve ${kind} "${name}" from npm or the bermooda registry.\n` +
            `Use a published npm package (e.g. @bermooda/${kind}-*), or --path / --git / --tarball.`
        );
        process.exit(/** @type {any} */ (npmErr).exitCode ?? EXIT.NETWORK);
      }

      const { pkg, version: ver, meta } = entry;
      if (!meta.tarball) {
        error(`Registry entry for ${pkg.id}@${ver} has no tarball URL`);
        process.exit(EXIT.USER);
      }
      info(
        `npm package "${spec}" not found; installing from bermooda registry`
      );
      const tmp = makeTempDir(`${kind}-registry`);
      const sourceDir = await extractTarball(
        meta.tarball,
        join(tmp, 'source'),
        { integrity: meta.integrity }
      );
      return {
        sourceDir,
        id: pkg.id,
        cleanup: tmp,
      };
    }
  }

  error(`Invalid ${kind} package name: ${name}`);
  process.exit(EXIT.USER);
}

/**
 * @param {string} name
 */
function stripEmbeddedVersion(name) {
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    const at = name.indexOf('@', slash);
    return at === -1 ? name : name.slice(0, at);
  }
  const at = name.indexOf('@');
  return at === -1 ? name : name.slice(0, at);
}

/**
 * @param {string} name
 */
function embeddedVersion(name) {
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    const at = name.indexOf('@', slash);
    return at === -1 ? undefined : name.slice(at + 1);
  }
  const at = name.indexOf('@');
  return at === -1 ? undefined : name.slice(at + 1);
}

/**
 * Install a resolved extension into the shop and install its dependencies.
 * When a dependency install fails, the shop gets its previous state back: the
 * version that was replaced (or no folder), and its own package.json and
 * lockfile.
 * @param {{
 *   shopRoot: string,
 *   kind: 'plugin' | 'theme',
 *   source: ResolvedExtensionSource,
 *   replace?: boolean,
 *   skipDeps?: boolean,
 *   skipShopDeps?: boolean,
 *   skipLocalDeps?: boolean,
 * }} opts
 */
export async function installExtension(opts) {
  const { shopRoot, kind, source, replace = false, skipDeps = false } = opts;
  const skipShopDeps = opts.skipShopDeps ?? skipDeps;
  const skipLocalDeps = opts.skipLocalDeps ?? skipDeps;
  const { sourceDir, id, cleanup } = source;

  try {
    const shopPkg = readPackageJson(shopRoot);
    const extPkg = readPackageJson(sourceDir);
    assertEngineCompatible({
      shopVersion: shopPkg?.version,
      engine: extPkg?.bermooda?.engine,
      kind,
      id,
    });
    // A React (contract 1) theme or UI plugin installs, but a shop with the
    // Remix storefront skips it at startup: say so now.
    const contractMessage = contractWarning({
      shopVersion: shopPkg?.version,
      pkg: extPkg,
      kind,
      id,
      dir: sourceDir,
    });
    if (contractMessage) warn(contractMessage);

    const { destRoot, backup } = installFromPath({
      shopRoot,
      kind,
      id,
      sourceDir,
      replace,
    });
    const restoreManifests = snapshotFiles([
      join(shopRoot, 'package.json'),
      join(shopRoot, 'package-lock.json'),
    ]);

    try {
      // Peer / bermooda.dependencies → shop root (shared with the app)
      if (!skipShopDeps) {
        await mergeExtensionDependencies(shopRoot, destRoot);
      }

      // Extension-owned dependencies → app/plugins|themes/<id>/node_modules
      if (!skipLocalDeps) {
        await installExtensionLocalDependencies(destRoot);
      }
    } catch (err) {
      undoInstall(destRoot, backup);
      restoreManifests();
      warn(
        backup
          ? `Restored the previous version of ${kind} "${id}"`
          : `Removed ${kind} "${id}" again`
      );
      throw err;
    }

    return id;
  } finally {
    if (cleanup) removeTempDir(cleanup);
  }
}

/**
 * Remember the contents of files.
 * @param {string[]} paths
 * @returns {() => void} puts them back, and deletes files that did not exist
 */
function snapshotFiles(paths) {
  const before = paths.map((path) => ({ path, text: readTextIfExists(path) }));
  return () => {
    for (const { path, text } of before) {
      if (text === null) rmSync(path, { force: true });
      else writeFileSync(path, text, 'utf8');
    }
  };
}

/**
 * Merge peerDependencies and bermooda.dependencies into the shop, then npm install.
 * @param {string} shopRoot
 * @param {string} packageDir
 * @throws {Error} with `exitCode` when npm install fails
 */
export async function mergeExtensionDependencies(shopRoot, packageDir) {
  const pkg = readPackageJson(packageDir);
  if (!pkg) return;

  /** @type {Record<string, string>} */
  const deps = {
    ...(pkg.peerDependencies ?? {}),
    ...(pkg.bermooda?.dependencies ?? {}),
  };
  const keys = Object.keys(deps);
  if (keys.length === 0) return;

  info(
    `Merging ${keys.length} dependenc${keys.length === 1 ? 'y' : 'ies'} into shop package.json`
  );
  mergeDependencies(shopRoot, deps);
  const code = await npm(shopRoot, ['install']);
  if (code !== 0) {
    throw dependencyError(
      'npm install failed after merging extension dependencies'
    );
  }
}

/**
 * Shop-operator env var that opts extensions in to npm lifecycle scripts.
 * Same name and values as the shop's `install-extension-deps`.
 */
export const EXTENSION_INSTALL_SCRIPTS_ENV =
  'BERMOODA_EXTENSION_INSTALL_SCRIPTS';

const ALLOW_ALL_INSTALL_SCRIPTS = new Set(['1', 'true', 'all']);

/**
 * Whether npm lifecycle scripts (`preinstall`, `postinstall`, …) may run when
 * installing an extension's own dependencies.
 *
 * Off by default: they would run third-party code with the operator's
 * environment (env vars, registry tokens). Only the operator can opt in:
 * `1` / `true` / `all` for every extension, or a comma list of
 * `<kind>/<folder>` such as `plugins/resend,themes/default`. An extension's
 * own package.json cannot opt itself in.
 *
 * @param {string} extensionDir `app/<plugins|themes>/<folder>`
 * @param {string | undefined} setting Value of the env var
 * @returns {boolean}
 */
export function extensionInstallScriptsAllowed(extensionDir, setting) {
  const value = (setting ?? '').trim().toLowerCase();
  if (ALLOW_ALL_INSTALL_SCRIPTS.has(value)) return true;
  const id =
    `${basename(dirname(extensionDir))}/${basename(extensionDir)}`.toLowerCase();
  return value.split(',').some((entry) => entry.trim() === id);
}

/**
 * Install dependencies declared in an extension's own package.json into that
 * extension directory (app/plugins|themes/<id>/node_modules). Skips npm
 * lifecycle scripts unless {@link extensionInstallScriptsAllowed}.
 * @param {string} extensionDir
 * @throws {Error} with `exitCode` when npm install fails
 */
export async function installExtensionLocalDependencies(extensionDir) {
  const pkg = readPackageJson(extensionDir);
  if (!pkg) return;

  /** @type {Record<string, string>} */
  const deps = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
  };
  if (Object.keys(deps).length === 0) return;

  const allowScripts = extensionInstallScriptsAllowed(
    extensionDir,
    process.env[EXTENSION_INSTALL_SCRIPTS_ENV]
  );
  info(
    `Installing dependencies for ${pkg.name ?? extensionDir}…` +
      (allowScripts ? ' (lifecycle scripts allowed)' : '')
  );
  const code = await npm(
    extensionDir,
    allowScripts ? ['install'] : ['install', '--ignore-scripts']
  );
  if (code !== 0) {
    throw dependencyError(`npm install failed in ${extensionDir}`);
  }
}

/**
 * An error that ends the CLI with the "dependency install" exit code.
 * @param {string} message
 */
function dependencyError(message) {
  return Object.assign(new Error(message), { exitCode: EXIT.DEPS });
}
