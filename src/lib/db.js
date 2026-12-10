import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { EXIT } from './constants.js';
import { error, info, success } from './logger.js';
import { loadShopEnv, run } from './process.js';
import { detectDatabaseLayout } from './project.js';

/**
 * Migrate the shop database: `npm run setup` (falling back to
 * `npm run db:migrate`) on Drizzle shops, and on Prisma shops (bermooda 0.13
 * and older) a provider sync, then generate + migrate deploy.
 * @param {string} shopRoot
 * @param {{ provider?: 'sqlite' | 'postgresql' }} [opts]
 */
export async function setupDatabase(shopRoot, opts = {}) {
  const env = loadShopEnv(shopRoot);
  if (opts.provider === 'postgresql') {
    env.DATABASE_PROVIDER = 'postgresql';
  }

  const syncScript = join(shopRoot, 'scripts', 'sync-prisma-provider.js');
  if (
    existsSync(syncScript) &&
    (opts.provider === 'postgresql' || env.DATABASE_PROVIDER === 'postgresql')
  ) {
    info('Syncing Prisma provider for PostgreSQL…');
    const code = await run('node', [syncScript], { cwd: shopRoot, env });
    if (code !== 0) {
      error('Failed to sync Prisma provider');
      process.exit(EXIT.DB);
    }
  }

  if (detectDatabaseLayout(shopRoot) === 'drizzle') {
    info('Running database migrations…');
    const setupCode = await run('npm', ['run', 'setup'], {
      cwd: shopRoot,
      env,
    });
    if (setupCode !== 0) {
      // Fallback if the setup script is missing or fails before migrating
      const mig = await run('npm', ['run', 'db:migrate'], {
        cwd: shopRoot,
        env,
      });
      if (mig !== 0) {
        error('Database migration failed');
        process.exit(EXIT.DB);
      }
    }
    success('Database ready');
    return;
  }

  info('Running prisma generate + migrate deploy…');
  const setupCode = await run('npm', ['run', 'setup'], { cwd: shopRoot, env });
  if (setupCode !== 0) {
    // Fallback if setup script missing
    const gen = await run('npx', ['prisma', 'generate'], {
      cwd: shopRoot,
      env,
    });
    if (gen !== 0) {
      error('prisma generate failed');
      process.exit(EXIT.DB);
    }
    const mig = await run('npx', ['prisma', 'migrate', 'deploy'], {
      cwd: shopRoot,
      env,
    });
    if (mig !== 0) {
      error('prisma migrate deploy failed');
      process.exit(EXIT.DB);
    }
  }
  success('Database ready');
}
