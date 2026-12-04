import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  findNonModuleExtensions,
  remixUpgradeNotes,
} from '../src/lib/remix-upgrade.js';
import { createFixtureShop } from './helpers.js';

/**
 * @param {string} root
 * @param {string} rel
 * @param {Record<string, unknown>} pkg
 */
function writeExtension(root, rel, pkg) {
  mkdirSync(join(root, rel), { recursive: true });
  writeFileSync(join(root, rel, 'package.json'), JSON.stringify(pkg));
}

describe('findNonModuleExtensions', () => {
  it('lists themes and plugins whose package.json is not an ES module', () => {
    const root = createFixtureShop();
    writeExtension(root, 'app/themes/default', { name: 't' });
    writeExtension(root, 'app/themes/modern', { name: 'm', type: 'module' });
    writeExtension(root, 'app/plugins/resend', { type: 'commonjs' });
    mkdirSync(join(root, 'app', 'plugins', 'no-package'), { recursive: true });

    expect(findNonModuleExtensions(root)).toEqual([
      'app/plugins/resend',
      'app/themes/default',
    ]);
  });
});

describe('remixUpgradeNotes', () => {
  it('is empty when Node is new enough and every extension is a module', () => {
    const root = createFixtureShop();
    writeExtension(root, 'app/themes/default', { type: 'module' });
    expect(remixUpgradeNotes(root, { nodeVersion: '24.3.0' })).toEqual([]);
  });

  it('names an old Node and the extensions to update', () => {
    const root = createFixtureShop();
    writeExtension(root, 'app/themes/default', { name: 't' });
    const notes = remixUpgradeNotes(root, { nodeVersion: '22.22.0' });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/Node 24\.3\.0 or later \(this is 22\.22\.0\)/);
    expect(notes[1]).toMatch(/app\/themes\/default/);
  });
});
