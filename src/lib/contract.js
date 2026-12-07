import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import semver from 'semver';

/**
 * The first bermooda version whose storefront runs on Remix: it renders
 * themes and plugin UI written for extension contract 2 (`remix/component`)
 * only, and skips React (contract 1) ones at startup.
 */
export const CONTRACT_2_SHOP_VERSION = '0.14.0';

/** Plugin files that mean the plugin has UI (as the shop's discovery checks). */
const PLUGIN_UI_PATHS = [
  'blocks',
  'admin/routes/index.server.js',
  'admin/routes.client.js',
  'storefront/routes/index.server.js',
  'storefront/routes.client.js',
];

/**
 * The extension contract a package declares in `bermooda.contract`: `1`
 * (React) when the field is missing.
 *
 * @param {Record<string, any> | null | undefined} pkg
 * @returns {number}
 */
export function extensionContract(pkg) {
  const contract = pkg?.bermooda?.contract;
  return contract === undefined || contract === null ? 1 : Number(contract);
}

/**
 * Whether a shop at `shopVersion` renders only contract-2 extensions.
 *
 * @param {string | null | undefined} shopVersion
 */
export function shopNeedsContract2(shopVersion) {
  const version = semver.valid(shopVersion);
  return version !== null && semver.gte(version, CONTRACT_2_SHOP_VERSION);
}

/**
 * Whether an extension has UI the contract applies to: every theme, and
 * plugins with blocks or admin or storefront routes. Server-only plugins
 * run under any contract.
 *
 * @param {'plugin' | 'theme'} kind
 * @param {string} dir the extension folder
 */
export function hasContractUi(kind, dir) {
  if (kind === 'theme') return true;
  return PLUGIN_UI_PATHS.some((path) => existsSync(join(dir, path)));
}

/**
 * Why the shop will skip this extension because of its contract, or `null`
 * when it will not. Only shops at {@link CONTRACT_2_SHOP_VERSION} or later
 * skip React (contract 1) themes and plugins with UI.
 *
 * @param {{
 *   shopVersion: string | null | undefined,
 *   pkg: Record<string, any> | null | undefined,
 *   kind: 'plugin' | 'theme',
 *   id: string,
 *   dir: string,
 * }} opts
 * @returns {string | null}
 */
export function contractWarning(opts) {
  const { shopVersion, pkg, kind, id, dir } = opts;
  if (!shopNeedsContract2(shopVersion)) return null;
  if (extensionContract(pkg) === 2) return null;
  if (!hasContractUi(kind, dir)) return null;
  const what =
    kind === 'theme' ? `Theme "${id}"` : `Plugin "${id}" has UI that`;
  return (
    `${what} is built for extension contract ${extensionContract(pkg)} (React). ` +
    `bermooda ${shopVersion} renders only contract 2 (remix/component) and skips it at startup. ` +
    `Install a version that declares "bermooda": { "contract": 2 }.`
  );
}

/**
 * Contract warnings for every theme and plugin installed in the shop.
 *
 * @param {string} shopRoot
 * @param {string | null | undefined} shopVersion
 * @returns {string[]}
 */
export function findContractWarnings(shopRoot, shopVersion) {
  /** @type {string[]} */
  const warnings = [];
  if (!shopNeedsContract2(shopVersion)) return warnings;
  for (const [folder, kind] of /** @type {const} */ ([
    ['themes', 'theme'],
    ['plugins', 'plugin'],
  ])) {
    const kindDir = join(shopRoot, 'app', folder);
    if (!existsSync(kindDir)) continue;
    const entries = readdirSync(kindDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const name of entries) {
      const dir = join(kindDir, name);
      const pkgPath = join(dir, 'package.json');
      if (!existsSync(pkgPath)) continue;
      let pkg;
      try {
        pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      } catch {
        continue;
      }
      const message = contractWarning({
        shopVersion,
        pkg,
        kind,
        id: pkg?.name ?? name,
        dir,
      });
      if (message) warnings.push(message);
    }
  }
  return warnings;
}
