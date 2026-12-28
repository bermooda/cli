import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureShopDotfiles } from '../src/lib/shop-files.js';
import { createFixtureShop } from './helpers.js';

const URL_DEPENDENCY = {
  name: 'bermooda',
  devDependencies: { plugin: 'https://codeload.example.com/plugin.tar.gz' },
};

describe('ensureShopDotfiles', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes a .gitignore that keeps secrets and databases out', () => {
    const shop = createFixtureShop({ withEnv: true, orm: 'drizzle' });
    writeFileSync(join(shop, '.env.example'), 'A=1\n');
    writeFileSync(join(shop, 'db', 'dev.db'), 'data');

    ensureShopDotfiles(shop);

    execFileSync('git', ['init', '-q'], { cwd: shop });
    execFileSync('git', ['add', '-A'], { cwd: shop });
    const files = execFileSync('git', ['ls-files'], {
      cwd: shop,
      encoding: 'utf8',
    }).split('\n');
    expect(files).toEqual(
      expect.arrayContaining(['.env.example', 'package.json'])
    );
    expect(files).not.toContain('.env');
    expect(files).not.toContain('db/dev.db');
  });

  it('keeps an existing .gitignore', () => {
    const shop = createFixtureShop();
    writeFileSync(join(shop, '.gitignore'), 'mine\n');
    ensureShopDotfiles(shop);
    expect(readFileSync(join(shop, '.gitignore'), 'utf8')).toBe('mine\n');
  });

  it('allows URL dependencies of a shop that lists one', () => {
    const shop = createFixtureShop();
    writeFileSync(join(shop, 'package.json'), JSON.stringify(URL_DEPENDENCY));
    writeFileSync(join(shop, '.npmrc'), 'fund=false');

    ensureShopDotfiles(shop);
    ensureShopDotfiles(shop);

    const npmrc = readFileSync(join(shop, '.npmrc'), 'utf8');
    expect(npmrc).toMatch(/^fund=false\n/);
    expect(npmrc.match(/^allow-remote=root$/gm)).toHaveLength(1);
  });

  it('leaves .npmrc alone when it is not needed or already decided', () => {
    const plain = createFixtureShop();
    ensureShopDotfiles(plain);
    expect(existsSync(join(plain, '.npmrc'))).toBe(false);

    const strict = createFixtureShop();
    writeFileSync(join(strict, 'package.json'), JSON.stringify(URL_DEPENDENCY));
    writeFileSync(join(strict, '.npmrc'), 'allow-remote=none\n');
    ensureShopDotfiles(strict);
    expect(readFileSync(join(strict, '.npmrc'), 'utf8')).toBe(
      'allow-remote=none\n'
    );
  });
});
