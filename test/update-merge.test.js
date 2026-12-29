import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  mergeAppRelease,
  safeShopPath,
  UPDATE_CORE_PATHS,
  UPDATE_PRESERVE,
} from '../src/lib/update-merge.js';

describe('mergeAppRelease', () => {
  it('copies core paths and preserves shop-only plugins', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-shop-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-rel-'));

    writeFileSync(join(shop, '.env'), 'SECRET=keepme\n');
    mkdirSync(join(shop, 'app', 'core'), { recursive: true });
    writeFileSync(join(shop, 'app', 'core', 'old.js'), 'old');
    mkdirSync(join(shop, 'app', 'plugins', 'user-only'), { recursive: true });
    writeFileSync(
      join(shop, 'app', 'plugins', 'user-only', 'manifest.js'),
      'export default {};'
    );
    mkdirSync(join(shop, 'app', 'plugins', 'sample-analytics'), {
      recursive: true,
    });
    writeFileSync(
      join(shop, 'app', 'plugins', 'sample-analytics', 'manifest.js'),
      'export default { v: 1 };'
    );

    mkdirSync(join(release, 'app', 'core'), { recursive: true });
    writeFileSync(join(release, 'app', 'core', 'new.js'), 'new');
    writeFileSync(join(release, 'package.json'), '{"name":"bermooda"}');
    mkdirSync(join(release, 'app', 'plugins', 'sample-analytics'), {
      recursive: true,
    });
    writeFileSync(
      join(release, 'app', 'plugins', 'sample-analytics', 'manifest.js'),
      'export default { v: 2 };'
    );

    const result = mergeAppRelease(shop, release, {
      sourceRef: 'v9.9.9',
    });

    expect(readFileSync(join(shop, '.env'), 'utf8')).toBe('SECRET=keepme\n');
    expect(readFileSync(join(shop, 'app', 'core', 'new.js'), 'utf8')).toBe(
      'new'
    );
    expect(existsSync(join(shop, 'app', 'core', 'old.js'))).toBe(false);
    expect(
      existsSync(join(shop, 'app', 'plugins', 'user-only', 'manifest.js'))
    ).toBe(true);
    expect(
      readFileSync(
        join(shop, 'app', 'plugins', 'sample-analytics', 'manifest.js'),
        'utf8'
      )
    ).toMatch(/v: 2/);
    expect(result.preservedPlugins).toEqual(['user-only']);

    const meta = JSON.parse(
      readFileSync(join(shop, '.bermooda', 'project.json'), 'utf8')
    );
    expect(meta.sourceRef).toBe('v9.9.9');
    expect(meta.updatedAt).toBeTruthy();
  });

  it('dry-run does not mutate shop files', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-dry-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-dry-rel-'));
    mkdirSync(join(shop, 'app', 'core'), { recursive: true });
    writeFileSync(join(shop, 'app', 'core', 'keep.js'), 'keep');
    mkdirSync(join(release, 'app', 'core'), { recursive: true });
    writeFileSync(join(release, 'app', 'core', 'new.js'), 'new');

    mergeAppRelease(shop, release, { sourceRef: 'x', dryRun: true });

    expect(existsSync(join(shop, 'app', 'core', 'keep.js'))).toBe(true);
    expect(existsSync(join(shop, 'app', 'core', 'new.js'))).toBe(false);
  });

  it('copies the Remix UI and asset server', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-ui-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-ui-rel-'));
    mkdirSync(join(release, 'app', 'ui', 'public'), { recursive: true });
    writeFileSync(join(release, 'app', 'ui', 'public', 'entry.js'), 'ui');
    writeFileSync(join(release, 'app', 'assets.server.js'), 'assets');

    const result = mergeAppRelease(shop, release, { sourceRef: 'u' });

    expect(
      readFileSync(join(shop, 'app', 'ui', 'public', 'entry.js'), 'utf8')
    ).toBe('ui');
    expect(readFileSync(join(shop, 'app', 'assets.server.js'), 'utf8')).toBe(
      'assets'
    );
    expect(result.copied).toEqual(
      expect.arrayContaining(['app/ui', 'app/assets.server.js'])
    );
  });

  it('removes the React Router and Vite files a release dropped', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-drop-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-drop-rel-'));
    for (const file of [
      'react-router.config.js',
      'vite.config.js',
      'jsconfig.json',
      'app/root.jsx',
      'app/entry.server.jsx',
      'app/components/ui/button.jsx',
      'app/hooks/use-toaster.jsx',
      'Dockerfile',
    ]) {
      mkdirSync(join(shop, file, '..'), { recursive: true });
      writeFileSync(join(shop, file), 'old');
    }
    mkdirSync(join(release, 'app'), { recursive: true });
    writeFileSync(join(release, 'app', 'root.jsx'), 'still shipped');

    const result = mergeAppRelease(shop, release, { sourceRef: 'r' });

    expect(result.removed.sort()).toEqual([
      'app/components',
      'app/entry.server.jsx',
      'app/hooks',
      'jsconfig.json',
      'react-router.config.js',
      'vite.config.js',
    ]);
    expect(existsSync(join(shop, 'vite.config.js'))).toBe(false);
    expect(existsSync(join(shop, 'app', 'components'))).toBe(false);
    // Still in the release: updated, not removed.
    expect(readFileSync(join(shop, 'app', 'root.jsx'), 'utf8')).toBe(
      'still shipped'
    );
    // Not a dropped path: left alone although the release lacks it.
    expect(existsSync(join(shop, 'Dockerfile'))).toBe(true);
  });

  it('removes the Prisma files and keeps the SQLite files', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-prisma-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-prisma-rel-'));
    for (const file of [
      'prisma.config.js',
      'prisma/schema.prisma',
      'prisma/seed.js',
      'prisma/migrations/20260101000000_init/migration.sql',
      'prisma/dev.db',
      'prisma/queue.db',
    ]) {
      mkdirSync(join(shop, file, '..'), { recursive: true });
      writeFileSync(join(shop, file), 'old');
    }
    for (const file of [
      'drizzle.config.js',
      'db/seed.js',
      'db/seed/catalog.js',
      'db/migrations/sqlite/0000_init/migration.sql',
    ]) {
      mkdirSync(join(release, file, '..'), { recursive: true });
      writeFileSync(join(release, file), 'new');
    }

    const result = mergeAppRelease(shop, release, { sourceRef: 'p' });

    expect(result.removed.sort()).toEqual([
      'prisma.config.js',
      'prisma/migrations',
      'prisma/schema.prisma',
      'prisma/seed.js',
    ]);
    expect(result.copied).toEqual(
      expect.arrayContaining([
        'db/migrations',
        'db/seed',
        'db/seed.js',
        'drizzle.config.js',
      ])
    );
    expect(existsSync(join(shop, 'prisma', 'schema.prisma'))).toBe(false);
    expect(readFileSync(join(shop, 'prisma', 'dev.db'), 'utf8')).toBe('old');
    expect(readFileSync(join(shop, 'prisma', 'queue.db'), 'utf8')).toBe('old');
    expect(
      existsSync(join(shop, 'db', 'migrations', 'sqlite', '0000_init'))
    ).toBe(true);
  });

  it('keeps the SQLite files under db/ when it replaces db/migrations', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-db-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-db-rel-'));
    mkdirSync(join(shop, 'db', 'migrations', 'sqlite', 'old'), {
      recursive: true,
    });
    writeFileSync(join(shop, 'db', 'dev.db'), 'data');
    mkdirSync(join(release, 'db', 'migrations', 'sqlite', 'new'), {
      recursive: true,
    });

    mergeAppRelease(shop, release, { sourceRef: 'd' });

    expect(readFileSync(join(shop, 'db', 'dev.db'), 'utf8')).toBe('data');
    expect(existsSync(join(shop, 'db', 'migrations', 'sqlite', 'old'))).toBe(
      false
    );
    expect(existsSync(join(shop, 'db', 'migrations', 'sqlite', 'new'))).toBe(
      true
    );
  });

  it('dry-run reports dropped paths without removing them', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-drop-dry-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-drop-dry-rel-'));
    writeFileSync(join(shop, 'vite.config.js'), 'old');

    const result = mergeAppRelease(shop, release, {
      sourceRef: 'd',
      dryRun: true,
    });

    expect(result.removed).toEqual(['vite.config.js']);
    expect(existsSync(join(shop, 'vite.config.js'))).toBe(true);
  });

  it('preserves shop-only themes', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-theme-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-theme-rel-'));
    mkdirSync(join(shop, 'app', 'themes', 'custom'), { recursive: true });
    writeFileSync(join(shop, 'app', 'themes', 'custom', 'x.js'), '1');
    mkdirSync(join(release, 'app', 'themes', 'default'), { recursive: true });
    writeFileSync(join(release, 'app', 'themes', 'default', 'x.js'), '2');

    const result = mergeAppRelease(shop, release, { sourceRef: 't' });
    expect(result.preservedThemes).toContain('custom');
    expect(existsSync(join(shop, 'app', 'themes', 'custom', 'x.js'))).toBe(
      true
    );
    expect(existsSync(join(shop, 'app', 'themes', 'default', 'x.js'))).toBe(
      true
    );
  });
});

describe('mergeAppRelease safety', () => {
  it('leaves the shop alone when the release cannot be copied', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-fail-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-fail-rel-'));
    mkdirSync(join(shop, 'app', 'core'), { recursive: true });
    writeFileSync(join(shop, 'app', 'core', 'old.js'), 'old');
    mkdirSync(join(release, 'app', 'core'), { recursive: true });
    writeFileSync(join(release, 'app', 'core', 'new.js'), 'new');
    // A path after app/core in the list that fs.cpSync refuses to copy
    execFileSync('mkfifo', [join(release, 'server.js')]);

    expect(() => mergeAppRelease(shop, release, { sourceRef: 'x' })).toThrow();

    expect(readdirSync(join(shop, 'app', 'core'))).toEqual(['old.js']);
    expect(readdirSync(join(shop, '.bermooda'))).toEqual([]);
  });

  it('keeps shop dependencies that installed extensions need', () => {
    const shop = mkdtempSync(join(tmpdir(), 'merge-deps-'));
    const release = mkdtempSync(join(tmpdir(), 'merge-deps-rel-'));
    const plugin = join(shop, 'app', 'plugins', 'search');
    mkdirSync(plugin, { recursive: true });
    writeFileSync(
      join(plugin, 'package.json'),
      JSON.stringify({
        peerDependencies: { 'remix': '^3.0.0', 'search-sdk': '^1.0.0' },
        bermooda: { dependencies: { native: '^2.0.0', unmet: '1.0.0' } },
      })
    );
    writeFileSync(
      join(shop, 'package.json'),
      JSON.stringify({
        name: 'bermooda',
        dependencies: {
          'remix': '3.0.0',
          'dropped-by-core': '1.0.0',
          'search-sdk': '^1.0.0',
          'native': '^2.0.0',
        },
      })
    );
    writeFileSync(
      join(release, 'package.json'),
      JSON.stringify({ name: 'bermooda', dependencies: { remix: '3.1.0' } })
    );

    mergeAppRelease(shop, release, { sourceRef: 'x' });

    const pkg = JSON.parse(readFileSync(join(shop, 'package.json'), 'utf8'));
    expect(pkg.dependencies).toEqual({
      'remix': '3.1.0',
      'search-sdk': '^1.0.0',
      'native': '^2.0.0',
    });
  });
});

describe('safeShopPath / allowlists', () => {
  it('allows paths inside shop', () => {
    const shop = mkdtempSync(join(tmpdir(), 'safe-'));
    expect(safeShopPath(shop, 'app/core')).toBe(join(shop, 'app/core'));
  });

  it('rejects path escape', () => {
    const shop = mkdtempSync(join(tmpdir(), 'safe-esc-'));
    expect(() => safeShopPath(shop, '../outside')).toThrow(/escapes/);
  });

  it('documents core paths and preserve list', () => {
    expect(UPDATE_CORE_PATHS).toContain('package.json');
    expect(UPDATE_CORE_PATHS).toContain('app/core');
    expect(UPDATE_CORE_PATHS).toContain('server.js');
    expect(UPDATE_CORE_PATHS).toContain('app/router.js');
    expect(UPDATE_PRESERVE).toContain('.env');
    expect(UPDATE_PRESERVE).toContain('node_modules');
  });
});
