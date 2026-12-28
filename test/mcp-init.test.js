import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mcpInit } from '../src/commands/mcp/init.js';
import { BOOTSTRAP_API_KEY_FILE, EXIT } from '../src/lib/constants.js';
import { createFixtureShop } from './helpers.js';

describe('mcpInit', () => {
  let exitSpy;
  let logSpy;
  let errorSpy;
  let warnSpy;
  /** @type {string | undefined} */
  let savedApiKey;

  beforeEach(() => {
    savedApiKey = process.env.BERMOODA_API_KEY;
    delete process.env.BERMOODA_API_KEY;
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    if (savedApiKey === undefined) {
      delete process.env.BERMOODA_API_KEY;
    } else {
      process.env.BERMOODA_API_KEY = savedApiKey;
    }
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('writes MCP config from shop .env', async () => {
    const shop = createFixtureShop();
    writeFileSync(
      join(shop, '.env'),
      'BERMOODA_URL=https://shop.example\nBERMOODA_API_KEY=berm_from_env\n'
    );

    await mcpInit({ cwd: shop });

    const config = JSON.parse(
      readFileSync(join(shop, '.cursor', 'mcp.json'), 'utf8')
    );
    expect(config.mcpServers.bermooda).toEqual({
      command: 'npx',
      args: ['-y', '@bermooda/mcp'],
      env: {
        BERMOODA_URL: 'https://shop.example',
        BERMOODA_API_KEY: 'berm_from_env',
      },
    });
    expect(logSpy.mock.calls.map((c) => c[0]).join('\n')).toMatch(
      /Claude Desktop/
    );
  });

  it('reads API key from bootstrap-api-key file when not in .env', async () => {
    const shop = createFixtureShop();
    mkdirSync(join(shop, '.bermooda'), { recursive: true });
    writeFileSync(join(shop, BOOTSTRAP_API_KEY_FILE), 'berm_bootstrap_key\n');

    await mcpInit({ cwd: shop, url: 'http://localhost:4000' });

    const config = JSON.parse(
      readFileSync(join(shop, '.cursor', 'mcp.json'), 'utf8')
    );
    expect(config.mcpServers.bermooda.env.BERMOODA_URL).toBe(
      'http://localhost:4000'
    );
    expect(config.mcpServers.bermooda.env.BERMOODA_API_KEY).toBe(
      'berm_bootstrap_key'
    );
  });

  it('merges bermooda into existing mcp.json', async () => {
    const shop = createFixtureShop();
    writeFileSync(join(shop, '.env'), 'BERMOODA_API_KEY=berm_merge\n');
    mkdirSync(join(shop, '.cursor'), { recursive: true });
    writeFileSync(
      join(shop, '.cursor', 'mcp.json'),
      `${JSON.stringify(
        {
          mcpServers: {
            other: { command: 'node', args: ['other.js'] },
            bermooda: {
              command: 'npx',
              args: ['-y', 'bermooda-mcp'],
              env: { BERMOODA_URL: 'http://old', BERMOODA_API_KEY: 'old' },
            },
          },
        },
        null,
        2
      )}\n`
    );

    await mcpInit({ cwd: shop, url: 'http://localhost:3000' });

    const config = JSON.parse(
      readFileSync(join(shop, '.cursor', 'mcp.json'), 'utf8')
    );
    // An entry written by an older CLI is corrected, and the user is told
    expect(config.mcpServers.bermooda.args).toEqual(['-y', '@bermooda/mcp']);
    expect(warnSpy.mock.calls.flat().join(' ')).toMatch(/wrong npm package/);
    expect(config.mcpServers.other).toEqual({
      command: 'node',
      args: ['other.js'],
    });
    expect(config.mcpServers.bermooda.env).toEqual({
      BERMOODA_URL: 'http://localhost:3000',
      BERMOODA_API_KEY: 'berm_merge',
    });
  });

  it('makes the config readable by its owner only', async () => {
    const shop = createFixtureShop();
    const path = join(shop, '.cursor', 'mcp.json');
    writeFileSync(join(shop, '.env'), 'BERMOODA_API_KEY=berm_mode\n');

    await mcpInit({ cwd: shop });
    expect(statSync(path).mode & 0o777).toBe(0o600);

    // Also a file that was there before with open permissions
    chmodSync(path, 0o644);
    await mcpInit({ cwd: shop });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('has git ignore the config without changing a tracked file', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'mono [1]-'));
    const shop = join(repo, 'shops', 'one');
    cpSync(createFixtureShop(), shop, { recursive: true });
    writeFileSync(join(shop, '.gitignore'), '.env\n');
    writeFileSync(join(shop, '.env'), 'BERMOODA_API_KEY=berm_git\n');
    const git = (...args) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
    git('init', '-q');

    await mcpInit({ cwd: shop });
    await mcpInit({ cwd: shop });

    git('add', '-A');
    expect(git('ls-files')).not.toContain('mcp.json');
    expect(git('ls-files')).toContain('shops/one/package.json');
    expect(readFileSync(join(shop, '.gitignore'), 'utf8')).toBe('.env\n');
    const exclude = readFileSync(join(repo, '.git/info/exclude'), 'utf8');
    expect(exclude.match(/mcp\.json/g)).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('warns when git already tracks the config', async () => {
    const shop = createFixtureShop();
    mkdirSync(join(shop, '.cursor'), { recursive: true });
    writeFileSync(join(shop, '.cursor', 'mcp.json'), '{}');
    execFileSync('git', ['init', '-q'], { cwd: shop });
    execFileSync('git', ['add', '.cursor/mcp.json'], { cwd: shop });

    await mcpInit({ cwd: shop, key: 'berm_tracked' });

    const warning = warnSpy.mock.calls.flat().join(' ');
    expect(warning).toMatch(/git rm --cached .cursor\/mcp.json/);
    expect(warning).not.toContain('berm_tracked');
  });

  it('adds the config to .gitignore in a shop without git', async () => {
    const shop = createFixtureShop();
    await mcpInit({ cwd: shop, key: 'berm_x' });
    execFileSync('git', ['init', '-q'], { cwd: shop });
    execFileSync('git', ['add', '-A'], { cwd: shop });
    const tracked = execFileSync('git', ['ls-files'], { cwd: shop });
    expect(String(tracked)).not.toContain('mcp.json');

    const other = createFixtureShop();
    writeFileSync(join(other, '.gitignore'), 'node_modules');
    await mcpInit({ cwd: other, key: 'berm_x' });
    await mcpInit({ cwd: other, key: 'berm_x' });
    expect(readFileSync(join(other, '.gitignore'), 'utf8')).toBe(
      'node_modules\n/.cursor/mcp.json\n'
    );
  });

  it('exits when no API key is available', async () => {
    const shop = createFixtureShop();

    await expect(mcpInit({ cwd: shop })).rejects.toThrow(`exit:${EXIT.USER}`);
    const errorText = errorSpy.mock.calls
      .map((call) => call.join(' '))
      .join('\n');
    expect(errorText).toMatch(/No API key found/);
  });

  it('prints json output without exposing the key', async () => {
    const shop = createFixtureShop();
    writeFileSync(
      join(shop, '.env'),
      'BERMOODA_API_KEY=berm_secret_key\nBERMOODA_URL=http://localhost:3000\n'
    );

    await mcpInit({ cwd: shop, json: true });

    const jsonLine = logSpy.mock.calls
      .map((call) => call[0])
      .find((line) => typeof line === 'string' && line.startsWith('{'));
    expect(jsonLine).toBeDefined();
    const parsed = JSON.parse(/** @type {string} */ (jsonLine));
    expect(parsed).toEqual({
      url: 'http://localhost:3000',
      keyPresent: true,
      path: join(shop, '.cursor', 'mcp.json'),
    });
    expect(jsonLine).not.toContain('berm_secret_key');
  });

  it('requires --force when existing mcp.json is invalid', async () => {
    const shop = createFixtureShop();
    writeFileSync(join(shop, '.env'), 'BERMOODA_API_KEY=berm_force\n');
    mkdirSync(join(shop, '.cursor'), { recursive: true });
    writeFileSync(join(shop, '.cursor', 'mcp.json'), '{not-json');

    await expect(mcpInit({ cwd: shop })).rejects.toThrow(`exit:${EXIT.USER}`);

    await mcpInit({ cwd: shop, force: true });
    const config = JSON.parse(
      readFileSync(join(shop, '.cursor', 'mcp.json'), 'utf8')
    );
    expect(config.mcpServers.bermooda.env.BERMOODA_API_KEY).toBe('berm_force');
  });
});
