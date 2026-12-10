import { mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { BERMOODA_DIR } from '../src/lib/constants.js';
import {
  assertInShop,
  detectDatabaseLayout,
  detectServerLayout,
  findProjectRoot,
  isShopRoot,
  readProjectMeta,
  shopDataDir,
  shopMetaDir,
} from '../src/lib/project.js';
import { createFixtureShop } from './helpers.js';

describe('detectServerLayout', () => {
  it('is react-router for shops without server.js', () => {
    expect(detectServerLayout(createFixtureShop())).toBe('react-router');
  });

  it('is remix for shops with a server.js', () => {
    const root = createFixtureShop();
    writeFileSync(join(root, 'server.js'), 'export {};\n');
    expect(detectServerLayout(root)).toBe('remix');
  });
});

describe('detectDatabaseLayout / shopDataDir', () => {
  it('is prisma, with SQLite files in prisma/, for older shops', () => {
    const root = createFixtureShop();
    expect(detectDatabaseLayout(root)).toBe('prisma');
    expect(shopDataDir(root)).toBe('prisma');
  });

  it('is drizzle, with SQLite files in db/, from bermooda 0.14 on', () => {
    const root = createFixtureShop({ orm: 'drizzle' });
    expect(detectDatabaseLayout(root)).toBe('drizzle');
    expect(shopDataDir(root)).toBe('db');
  });

  it('prefers drizzle when a shop still has prisma files', () => {
    const root = createFixtureShop();
    mkdirSync(join(root, 'db', 'migrations'), { recursive: true });
    expect(detectDatabaseLayout(root)).toBe('drizzle');
  });
});

describe('project detection', () => {
  it('detects a valid shop root and walks up from nested dirs', () => {
    const root = createFixtureShop({ version: '0.0.0' });
    expect(isShopRoot(root)).toBe(true);
    expect(findProjectRoot(join(root, 'app', 'core'))).toBe(root);
  });

  it('rejects unrelated package names', () => {
    const root = createFixtureShop({ name: 'other' });
    expect(isShopRoot(root)).toBe(false);
    expect(findProjectRoot(root)).toBe(null);
  });

  it('requires a database: prisma/schema.prisma or Drizzle', () => {
    const root = createFixtureShop();
    unlinkSync(join(root, 'prisma', 'schema.prisma'));
    expect(isShopRoot(root)).toBe(false);
  });

  it('detects a Drizzle shop (bermooda 0.14) and walks up from nested dirs', () => {
    const root = createFixtureShop({ orm: 'drizzle' });
    expect(isShopRoot(root)).toBe(true);
    expect(findProjectRoot(join(root, 'app', 'core'))).toBe(root);
  });

  it('accepts db/migrations or drizzle.config.js alone', () => {
    const withMigrations = createFixtureShop({ orm: 'drizzle' });
    unlinkSync(join(withMigrations, 'drizzle.config.js'));
    expect(isShopRoot(withMigrations)).toBe(true);

    const withConfig = createFixtureShop({ orm: 'drizzle' });
    rmSync(join(withConfig, 'db'), { recursive: true });
    expect(isShopRoot(withConfig)).toBe(true);
  });

  it('reads project meta and shopMetaDir', () => {
    const root = createFixtureShop({
      withMeta: { sourceRef: 'v1.0.0', installMode: 'local' },
    });
    expect(readProjectMeta(root)).toEqual({
      sourceRef: 'v1.0.0',
      installMode: 'local',
    });
    expect(shopMetaDir(root)).toBe(join(root, BERMOODA_DIR));
  });

  it('returns null for missing or invalid project.json', () => {
    const root = createFixtureShop();
    expect(readProjectMeta(root)).toBe(null);

    mkdirSync(join(root, '.bermooda'), { recursive: true });
    writeFileSync(join(root, '.bermooda', 'project.json'), '{not-json');
    expect(readProjectMeta(root)).toBe(null);
  });
});

describe('assertInShop', () => {
  let exitSpy;

  afterEach(() => {
    exitSpy?.mockRestore();
  });

  it('returns shop root when inside a shop', () => {
    const root = createFixtureShop();
    expect(assertInShop(join(root, 'app'))).toBe(root);
  });

  it('exits with USER code when not in a shop', () => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const notShop = createFixtureShop({ name: 'other' });
    expect(() => assertInShop(notShop)).toThrow(/exit:1/);
  });
});
