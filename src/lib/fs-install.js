import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

import { BERMOODA_DIR, EXIT, SAFE_ID_RE } from './constants.js';
import { downloadFile, networkError } from './fetch.js';
import { error, info, success, warn } from './logger.js';
import { run } from './process.js';
import { makeTempDir, removeTempDir } from './temp.js';

/**
 * Ensure a path stays inside baseDir (zip-slip protection).
 * @param {string} baseDir
 * @param {string} targetPath
 */
export function assertInside(baseDir, targetPath) {
  const base = resolve(baseDir) + sep;
  const target = resolve(targetPath);
  if (target !== resolve(baseDir) && !target.startsWith(base)) {
    throw new Error(`Refusing path outside target: ${targetPath}`);
  }
}

/**
 * Move a file or directory to a path where nothing exists, also across file
 * systems (a shop folder can be a mounted volume).
 * @param {string} from
 * @param {string} to
 */
export function movePath(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EXDEV') throw err;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/**
 * Copy an extension's files. Leaves out its `.git` folder, which would make the
 * shop's own git repository treat the extension as a submodule, and links that
 * lead out of the extension.
 * @param {string} sourceDir
 * @param {string} destDir
 */
function copyExtensionFiles(sourceDir, destDir) {
  const root = realpathSync(sourceDir);
  cpSync(root, destDir, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      if (basename(src) === '.git' && dirname(src) === root) return false;
      if (!lstatSync(src).isSymbolicLink() || linkStaysInside(root, src)) {
        return true;
      }
      warn(`Skipped link that leads out of the package: ${src}`);
      return false;
    },
  });
}

/**
 * @param {string} root Real path of the directory
 * @param {string} link
 */
function linkStaysInside(root, link) {
  if (isAbsolute(readlinkSync(link))) return false;
  try {
    assertInside(root, realpathSync(link));
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy a local directory into shop plugins or themes folder. The copy is
 * complete before anything in the shop is replaced.
 * @param {{
 *   shopRoot: string,
 *   kind: 'plugin' | 'theme',
 *   id: string,
 *   sourceDir: string,
 *   replace?: boolean,
 * }} opts
 * @returns {{ destRoot: string, backup: string | null }} the installed folder,
 *   and the backup of the version it replaced
 */
export function installFromPath(opts) {
  const { shopRoot, kind, id, sourceDir, replace } = opts;
  if (!SAFE_ID_RE.test(id)) {
    error(`Invalid ${kind} id "${id}"`);
    process.exit(EXIT.USER);
  }
  const destRoot =
    kind === 'plugin'
      ? join(shopRoot, 'app', 'plugins', id)
      : join(shopRoot, 'app', 'themes', id);

  assertInside(join(shopRoot, 'app'), destRoot);

  const shape = validatePackageShape(sourceDir, kind);
  if (!shape.ok) {
    error(`Invalid ${kind} package at ${sourceDir}: ${shape.reason}`);
    process.exit(EXIT.USER);
  }

  if (existsSync(destRoot) && !replace) {
    error(
      `${kind} "${id}" already exists at ${destRoot}. Use update to replace.`
    );
    process.exit(EXIT.USER);
  }

  mkdirSync(dirname(destRoot), { recursive: true });
  // Dot folders are not read as extensions, by the CLI or by the shop
  const staging = mkdtempSync(join(dirname(destRoot), `.${id}-`));
  let backup = null;
  try {
    const staged = join(staging, id);
    copyExtensionFiles(sourceDir, staged);
    if (existsSync(destRoot)) {
      backup = join(
        shopRoot,
        BERMOODA_DIR,
        'backups',
        `${kind}s`,
        `${id}-${Date.now()}`
      );
      info(`Backing up existing ${kind} to ${backup}`);
      movePath(destRoot, backup);
    }
    try {
      movePath(staged, destRoot);
    } catch (err) {
      undoInstall(destRoot, backup);
      throw err;
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  success(`Installed ${kind} "${id}" → ${destRoot}`);
  return { destRoot, backup };
}

/**
 * Take back an {@link installFromPath}: the previous version returns to its
 * place, or the folder goes when there was none.
 * @param {string} destRoot
 * @param {string | null} backup
 */
export function undoInstall(destRoot, backup) {
  rmSync(destRoot, { recursive: true, force: true });
  if (backup) movePath(backup, destRoot);
}

/**
 * Extract a tarball URL or local file into a temp dir, return package root.
 * @param {string} tarball
 * @param {string} extractParent
 * @param {{ integrity?: string }} [opts] `integrity`: the checksum a registry
 *   lists for the tarball (`sha512-…`)
 */
export async function extractTarball(tarball, extractParent, opts = {}) {
  mkdirSync(extractParent, { recursive: true });
  if (/^https?:\/\//i.test(tarball)) {
    const downloadDir = makeTempDir('download');
    const file = join(downloadDir, 'package.tgz');
    const { ok, status } = await downloadFile(tarball, file);
    if (!ok) throw networkError(`Failed to download tarball (${status})`);
    await extractLocalTarball(file, extractParent, opts.integrity);
    removeTempDir(downloadDir);
  } else {
    await extractLocalTarball(tarball, extractParent, opts.integrity);
  }

  const entries = readdirSync(extractParent);
  if (
    entries.length === 1 &&
    statSync(join(extractParent, entries[0])).isDirectory()
  ) {
    return join(extractParent, entries[0]);
  }
  return extractParent;
}

/**
 * @param {string} file
 * @param {string} dest
 * @param {string} [integrity]
 */
async function extractLocalTarball(file, dest, integrity) {
  if (integrity && !matchesIntegrity(readFileSync(file), integrity)) {
    throw networkError('Tarball does not match the checksum in the registry');
  }
  const code = await run('tar', ['-xzf', file, '-C', dest]);
  if (code !== 0) throw networkError('Failed to extract package tarball');
}

/**
 * Check data against a Subresource Integrity string (as in npm lockfiles). When
 * it lists several algorithms, the strongest decides.
 * @param {Buffer} data
 * @param {string} integrity
 * @returns {boolean}
 */
export function matchesIntegrity(data, integrity) {
  const hashes = integrity.trim().split(/\s+/);
  for (const algorithm of ['sha512', 'sha384', 'sha256']) {
    const expected = hashes
      .filter((hash) => hash.startsWith(`${algorithm}-`))
      .map((hash) => hash.slice(algorithm.length + 1).split('?')[0]);
    if (expected.length > 0) {
      return expected.includes(
        createHash(algorithm).update(data).digest('base64')
      );
    }
  }
  return false;
}

/**
 * Validate installed package shape for plugins/themes.
 * @param {string} dir
 * @param {'plugin' | 'theme'} kind
 * @returns {{ ok: boolean, reason?: string }}
 */
export function validatePackageShape(dir, kind) {
  if (kind === 'plugin') {
    const hasManifest = existsSync(join(dir, 'manifest.js'));
    const hasIndex =
      existsSync(join(dir, 'index.server.js')) ||
      existsSync(join(dir, 'index.js'));
    if (!hasManifest && !hasIndex) {
      return {
        ok: false,
        reason: 'plugin must include manifest.js and/or index.server.js',
      };
    }
    return { ok: true };
  }
  // Themes: directory with at least one component-ish file, or manifest
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, reason: 'theme path is not a directory' };
  }
  const entries = readdirSync(dir);
  if (entries.length === 0) {
    return { ok: false, reason: 'theme directory is empty' };
  }
  return { ok: true };
}

/**
 * Try to read id from manifest.js (best-effort string match) or package.json.
 * Folder on disk = bermooda.slug (preferred), so slug takes highest priority.
 * @param {string} dir
 * @param {'plugin' | 'theme'} kind
 */
export function detectPackageId(dir, kind) {
  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      // bermooda.slug is canonical: the folder on disk equals the slug.
      if (pkg.bermooda?.slug && SAFE_ID_RE.test(pkg.bermooda.slug)) {
        return pkg.bermooda.slug;
      }
      if (pkg.bermooda?.id && SAFE_ID_RE.test(pkg.bermooda.id)) {
        return pkg.bermooda.id;
      }
      if (pkg.name) {
        let slug = String(pkg.name).replace(/^@[^/]+\//, '');
        // Official packages use @bermooda/theme-* and @bermooda/plugin-*
        if (kind === 'theme' && slug.startsWith('theme-')) {
          slug = slug.slice('theme-'.length);
        } else if (kind === 'plugin' && slug.startsWith('plugin-')) {
          slug = slug.slice('plugin-'.length);
        }
        slug = slug.replace(/[^a-z0-9-]/gi, '-').toLowerCase();
        if (SAFE_ID_RE.test(slug)) return slug;
      }
    } catch {
      // ignore
    }
  }

  const manifestPath = join(dir, 'manifest.js');
  if (existsSync(manifestPath)) {
    const text = readFileSync(manifestPath, 'utf8');
    const m = text.match(/id\s*:\s*['"]([a-z0-9-]+)['"]/);
    if (m) return m[1];
  }

  // folder name fallback
  const base = dir.split(/[/\\]/).filter(Boolean).pop();
  if (base && SAFE_ID_RE.test(base)) return base;

  error(`Could not detect ${kind} id in ${dir}`);
  process.exit(EXIT.USER);
}

/**
 * List installed plugins or themes from filesystem.
 * @param {string} shopRoot
 * @param {'plugin' | 'theme'} kind
 * @returns {{ id: string, path: string, version?: string }[]}
 */
export function listInstalled(shopRoot, kind) {
  const root =
    kind === 'plugin'
      ? join(shopRoot, 'app', 'plugins')
      : join(shopRoot, 'app', 'themes');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((name) => {
      const p = join(root, name);
      return statSync(p).isDirectory() && !name.startsWith('.');
    })
    .map((id) => {
      let version;
      const manifest = join(root, id, 'manifest.js');
      if (existsSync(manifest)) {
        const text = readFileSync(manifest, 'utf8');
        const m = text.match(/version\s*:\s*['"]([^'"]+)['"]/);
        if (m) version = m[1];
      }
      return { id, path: join(root, id), version };
    });
}

/**
 * Folder of an installed plugin or theme, or null. `id` has to be the name of a
 * folder in the shop's plugins or themes; a path such as `..` finds nothing.
 * @param {string} shopRoot
 * @param {'plugin' | 'theme'} kind
 * @param {string} id
 * @returns {string | null}
 */
export function findInstalled(shopRoot, kind, id) {
  const root = join(shopRoot, 'app', `${kind}s`);
  if (!existsSync(root) || !readdirSync(root).includes(id)) return null;
  return join(root, id);
}
