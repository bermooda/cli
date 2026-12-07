import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  contractWarning,
  extensionContract,
  findContractWarnings,
  hasContractUi,
  shopNeedsContract2,
} from '../src/lib/contract.js';
import { createFixtureShop } from './helpers.js';

/**
 * @param {string} root
 * @param {string} rel
 * @param {Record<string, unknown>} pkg
 * @param {string[]} [files]
 */
function writeExtension(root, rel, pkg, files = []) {
  const dir = join(root, rel);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  for (const file of files) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), 'export const routes = [];\n');
  }
  return dir;
}

describe('extensionContract', () => {
  it('is 1 without the field and the declared number otherwise', () => {
    expect(extensionContract({ bermooda: {} })).toBe(1);
    expect(extensionContract(null)).toBe(1);
    expect(extensionContract({ bermooda: { contract: 2 } })).toBe(2);
  });
});

describe('shopNeedsContract2', () => {
  it('is true from 0.14.0 on', () => {
    expect(shopNeedsContract2('0.13.9')).toBe(false);
    expect(shopNeedsContract2('0.14.0')).toBe(true);
    expect(shopNeedsContract2('1.0.0')).toBe(true);
    expect(shopNeedsContract2(undefined)).toBe(false);
  });
});

describe('hasContractUi', () => {
  it('counts every theme and plugins with blocks or route files', () => {
    const root = createFixtureShop();
    const serverOnly = writeExtension(root, 'app/plugins/resend', {});
    const withRoutes = writeExtension(root, 'app/plugins/reviews', {}, [
      'storefront/routes/index.server.js',
    ]);
    const withBlocks = writeExtension(root, 'app/plugins/banner', {}, [
      'blocks/home/hero.jsx',
    ]);

    expect(hasContractUi('theme', join(root, 'app/themes/default'))).toBe(true);
    expect(hasContractUi('plugin', serverOnly)).toBe(false);
    expect(hasContractUi('plugin', withRoutes)).toBe(true);
    expect(hasContractUi('plugin', withBlocks)).toBe(true);
  });
});

describe('contractWarning', () => {
  const root = createFixtureShop();
  const themeDir = join(root, 'app/themes/default');

  it('warns about a React theme in a shop with the Remix storefront', () => {
    const message = contractWarning({
      shopVersion: '0.14.0',
      pkg: { bermooda: {} },
      kind: 'theme',
      id: '@bermooda/theme-default',
      dir: themeDir,
    });
    expect(message).toContain('Theme "@bermooda/theme-default"');
    expect(message).toContain('contract 1 (React)');
    expect(message).toContain('"contract": 2');
  });

  it('says nothing for contract 2, older shops or server-only plugins', () => {
    const base = { kind: 'theme', id: 't', dir: themeDir };
    expect(
      contractWarning({
        ...base,
        shopVersion: '0.14.0',
        pkg: { bermooda: { contract: 2 } },
      })
    ).toBeNull();
    expect(
      contractWarning({ ...base, shopVersion: '0.13.0', pkg: {} })
    ).toBeNull();
    const serverOnly = writeExtension(root, 'app/plugins/resend', {});
    expect(
      contractWarning({
        shopVersion: '0.14.0',
        pkg: {},
        kind: 'plugin',
        id: 'resend',
        dir: serverOnly,
      })
    ).toBeNull();
  });
});

describe('findContractWarnings', () => {
  it('lists the installed React themes and UI plugins', () => {
    const root = createFixtureShop({ version: '0.14.0' });
    writeExtension(root, 'app/themes/default', { name: '@b/theme-default' });
    writeExtension(root, 'app/themes/paper', {
      name: '@b/theme-paper',
      bermooda: { contract: 2 },
    });
    writeExtension(root, 'app/plugins/resend', { name: '@b/plugin-resend' });
    writeExtension(root, 'app/plugins/reviews', { name: '@b/reviews' }, [
      'admin/routes.client.js',
    ]);

    const warnings = findContractWarnings(root, '0.14.0');

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('Theme "@b/theme-default"');
    expect(warnings[1]).toContain('Plugin "@b/reviews" has UI');
    expect(findContractWarnings(root, '0.13.0')).toEqual([]);
  });
});
