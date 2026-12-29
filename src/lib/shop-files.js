import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { info } from './logger.js';
import { readPackageJson } from './package-json.js';
import { readTextIfExists, runCapture } from './process.js';

/** `.gitignore` for a shop that has none: secrets, databases and build output. */
const SHOP_GITIGNORE = `node_modules/
/build/
.DS_Store

# Secrets
.env
.env.*
!.env.example
/.bermooda/bootstrap-api-key
/.cursor/mcp.json

# Backups of replaced plugins and themes
/.bermooda/backups/

# SQLite databases
*.db
*.db-journal
*.db-shm
*.db-wal
`;

const ALLOW_REMOTE = `# The shop's package.json lists a dependency by tarball URL, which npm 12
# refuses unless allowed. "root" allows it for this package.json only.
allow-remote=root
`;

/**
 * Give a shop the dotfiles that npm leaves out of every package it publishes:
 * a `.gitignore`, and the `.npmrc` setting npm 12 needs to install a shop whose
 * package.json lists a dependency by URL. Existing files are kept; `.npmrc`
 * only gets the setting added when it has none.
 *
 * @param {string} shopRoot
 */
export function ensureShopDotfiles(shopRoot) {
  if (ensureGitignore(shopRoot)) info('Wrote .gitignore');

  const npmrc = join(shopRoot, '.npmrc');
  const current = readTextIfExists(npmrc) ?? '';
  if (hasUrlDependency(shopRoot) && !/^\s*allow-remote\s*=/m.test(current)) {
    appendLines(npmrc, ALLOW_REMOTE);
    info('Set allow-remote=root in .npmrc');
  }
}

/**
 * @param {string} shopRoot
 * @returns {boolean} whether the shop had none and one was written
 */
function ensureGitignore(shopRoot) {
  const path = join(shopRoot, '.gitignore');
  if (existsSync(path)) return false;
  writeFileSync(path, SHOP_GITIGNORE, 'utf8');
  return true;
}

/**
 * @param {string} shopRoot
 */
function hasUrlDependency(shopRoot) {
  const pkg = readPackageJson(shopRoot);
  return [
    pkg?.dependencies,
    pkg?.devDependencies,
    pkg?.optionalDependencies,
  ].some((deps) =>
    Object.values(deps ?? {}).some((range) => /^https?:/i.test(String(range)))
  );
}

/**
 * Keep a file that holds a secret out of git. In a checkout the entry goes to
 * the clone's own `info/exclude`, so no tracked file changes and
 * `bermooda update` can still fast-forward; elsewhere it goes to `.gitignore`,
 * for a repository created later.
 *
 * @param {string} shopRoot
 * @param {string} file Path relative to the shop, with forward slashes
 * @returns {Promise<{ tracked: boolean }>} `tracked` when git already tracks
 *   the file, so ignoring it has no effect
 */
export async function keepOutOfGit(shopRoot, file) {
  const git = (/** @type {string[]} */ ...args) =>
    runCapture('git', args, { cwd: shopRoot });

  const prefix = await git('rev-parse', '--show-prefix');
  if (prefix.code !== 0) {
    ensureGitignore(shopRoot);
    const gitignore = join(shopRoot, '.gitignore');
    const lines = readFileSync(gitignore, 'utf8').split(/\r?\n/);
    if (!lines.includes(`/${file}`)) appendLines(gitignore, `/${file}\n`);
    return { tracked: false };
  }

  if ((await git('ls-files', '--error-unmatch', '--', file)).code === 0) {
    return { tracked: true };
  }
  if ((await git('check-ignore', '-q', '--', file)).code !== 0) {
    const { stdout } = await git('rev-parse', '--git-path', 'info/exclude');
    const exclude = resolve(shopRoot, stdout.replace(/\r?\n$/, ''));
    const dir = prefix.stdout.replace(/\r?\n$/, '').replace(/[\\*?[]/g, '\\$&');
    mkdirSync(dirname(exclude), { recursive: true });
    appendLines(exclude, `/${dir}${file}\n`);
  }
  return { tracked: false };
}

/**
 * Append to a text file (created when missing), starting on a new line.
 * @param {string} path
 * @param {string} text
 */
function appendLines(path, text) {
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const separator = current && !current.endsWith('\n') ? '\n' : '';
  appendFileSync(path, separator + text, 'utf8');
}
