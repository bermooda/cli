import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { makeTempDir, removeTempDir } from '../src/lib/temp.js';

const TEMP_MODULE = new URL('../src/lib/temp.js', import.meta.url).href;

/** Run code that has `makeTempDir`, in a process with its own temp folder. */
function runWithTmp(code) {
  const tmp = mkdtempSync(join(tmpdir(), 'temp-test-'));
  const { status, stdout } = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { makeTempDir } from ${JSON.stringify(TEMP_MODULE)};\n${code}`,
    ],
    { env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8' }
  );
  return { status, stdout, left: readdirSync(tmp) };
}

describe('makeTempDir', () => {
  it('creates a new private directory each time', () => {
    const a = makeTempDir('test');
    const b = makeTempDir('test');
    expect(a).not.toBe(b);
    expect(statSync(a).mode & 0o777).toBe(0o700);
    removeTempDir(a);
    removeTempDir(b);
  });

  it('leaves nothing behind when the command exits early', () => {
    const result = runWithTmp(
      `console.log(makeTempDir('a') !== makeTempDir('b')); process.exit(2);`
    );
    expect(result).toEqual({ status: 2, stdout: 'true\n', left: [] });
  });

  it('leaves nothing behind on Ctrl-C', () => {
    const result = runWithTmp(
      `makeTempDir('a'); setInterval(() => {}, 1000); process.kill(process.pid, 'SIGINT');`
    );
    expect(result).toEqual({ status: 130, stdout: '', left: [] });
  });
});
