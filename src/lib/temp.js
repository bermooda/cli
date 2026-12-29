import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { EXIT } from './constants.js';

/** @type {Set<string>} */
const tempDirs = new Set();
let hooked = false;

/**
 * Create a private temp directory under a random name. It is deleted when the
 * process ends, so commands that stop early with `process.exit` or Ctrl-C leave
 * nothing behind; delete it sooner with {@link removeTempDir}.
 *
 * The directory itself is readable by this user only. Put a tree that is copied
 * into a shop in a subdirectory, so the copy does not take over that mode.
 *
 * @param {string} label
 * @returns {string}
 */
export function makeTempDir(label) {
  if (!hooked) {
    hooked = true;
    process.on('exit', removeAllTempDirs);
    process.once('SIGINT', () => process.exit(EXIT.SIGINT));
  }
  const dir = mkdtempSync(join(tmpdir(), `bermooda-${label}-`));
  tempDirs.add(dir);
  return dir;
}

/**
 * @param {string} dir A directory from {@link makeTempDir}
 */
export function removeTempDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  tempDirs.delete(dir);
}

/** Delete every temp directory still there (runs when the process ends). */
export function removeAllTempDirs() {
  for (const dir of tempDirs) removeTempDir(dir);
}
