import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import semver from 'semver';

/** Lowest Node version a shop with a Remix v3 server (`server.js`) runs on. */
export const REMIX_MIN_NODE = '24.3.0';

/** Upgrade guide, relative to the shop root. */
export const REMIX_UPGRADE_GUIDE = 'docs/upgrading/remix-v3.md';

/**
 * Installed themes and plugins whose package.json does not set
 * `"type": "module"`. A Remix-layout shop runs extensions from source with
 * Node, which reads `.js` files in such a package as CommonJS and fails.
 *
 * @param {string} shopRoot
 * @returns {string[]} Paths relative to the shop root, e.g. `app/themes/x`
 */
export function findNonModuleExtensions(shopRoot) {
  /** @type {string[]} */
  const found = [];
  for (const kind of ['themes', 'plugins']) {
    const dir = join(shopRoot, 'app', kind);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(dir, entry.name, 'package.json');
      if (!existsSync(pkgPath)) continue;
      /** @type {{ type?: string }} */
      let pkg;
      try {
        pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      } catch {
        continue;
      }
      if (pkg.type !== 'module') found.push(`app/${kind}/${entry.name}`);
    }
  }
  return found.sort();
}

/**
 * What a shop needs after an update moved it onto the Remix v3 server, as
 * lines for the user. Empty when nothing needs doing.
 *
 * @param {string} shopRoot
 * @param {{ nodeVersion?: string }} [opts]
 * @returns {string[]}
 */
export function remixUpgradeNotes(shopRoot, opts = {}) {
  const nodeVersion = opts.nodeVersion ?? process.versions.node;
  /** @type {string[]} */
  const notes = [];
  if (semver.lt(nodeVersion, REMIX_MIN_NODE)) {
    notes.push(
      `The shop now needs Node ${REMIX_MIN_NODE} or later (this is ${nodeVersion}).`
    );
  }
  const extensions = findNonModuleExtensions(shopRoot);
  if (extensions.length > 0) {
    notes.push(
      `Update these extensions, or add "type": "module" to their package.json: ${extensions.join(', ')}.`
    );
  }
  return notes;
}
