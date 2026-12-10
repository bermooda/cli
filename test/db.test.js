import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/process.js', () => ({
  loadShopEnv: () => ({}),
  run: vi.fn(),
}));

const { run } = await import('../src/lib/process.js');
const { setupDatabase } = await import('../src/lib/db.js');
const { createFixtureShop } = await import('./helpers.js');

/** @returns {string[][]} the commands run, as [command, ...args] */
function commands() {
  return run.mock.calls.map(([command, args]) => [command, ...args]);
}

describe('setupDatabase', () => {
  let exitSpy;

  beforeEach(() => {
    run.mockReset();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
  });

  afterEach(() => {
    exitSpy.mockRestore();
  });

  it('runs npm run setup on a Drizzle shop', async () => {
    run.mockResolvedValue(0);
    await setupDatabase(createFixtureShop({ orm: 'drizzle' }));
    expect(commands()).toEqual([['npm', 'run', 'setup']]);
  });

  it('falls back to npm run db:migrate, never Prisma', async () => {
    run.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await setupDatabase(createFixtureShop({ orm: 'drizzle' }));
    expect(commands()).toEqual([
      ['npm', 'run', 'setup'],
      ['npm', 'run', 'db:migrate'],
    ]);
  });

  it('exits with the DB code when the migration fails', async () => {
    run.mockResolvedValue(1);
    await expect(
      setupDatabase(createFixtureShop({ orm: 'drizzle' }))
    ).rejects.toThrow(/exit:4/);
  });

  it('keeps the Prisma fallback for older shops', async () => {
    run.mockResolvedValueOnce(1).mockResolvedValue(0);
    await setupDatabase(createFixtureShop());
    expect(commands()).toEqual([
      ['npm', 'run', 'setup'],
      ['npx', 'prisma', 'generate'],
      ['npx', 'prisma', 'migrate', 'deploy'],
    ]);
  });
});
