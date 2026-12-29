import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { EXIT } from './constants.js';

/** Time limit for small JSON requests (release lookup, registry index). */
export const API_TIMEOUT_MS = 15_000;

/** Time limit for a whole tarball download. */
export const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/**
 * An error that ends the CLI with the "network" exit code.
 * @param {string} message
 * @returns {Error & { exitCode: number }}
 */
export function networkError(message) {
  return Object.assign(new Error(message), { exitCode: EXIT.NETWORK });
}

/**
 * Download an HTTPS URL into a file, within {@link DOWNLOAD_TIMEOUT_MS}.
 * Redirects are followed as long as they end on HTTPS.
 *
 * @param {string} url
 * @param {string} dest
 * @param {{ timeoutMs?: number }} [opts]
 * @returns {Promise<{ ok: boolean, status: number }>} `ok: false` for an HTTP
 *   error status; nothing is written then
 * @throws {Error} with `exitCode` when the download fails or takes too long
 */
export async function downloadFile(url, dest, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  if (!isHttps(url)) throw networkError('Only HTTPS tarball URLs are allowed');
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': '@bermooda/cli' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.url && !isHttps(res.url)) {
      await res.body?.cancel();
      throw networkError('it redirects to a URL that is not HTTPS');
    }
    if (!res.ok) {
      await res.body?.cancel();
      return { ok: false, status: res.status };
    }
    if (!res.body) throw networkError('empty response');
    await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
    return { ok: true, status: res.status };
  } catch (err) {
    const { name, message, cause } = /** @type {any} */ (err);
    const reason =
      name === 'TimeoutError'
        ? `no complete response within ${Math.round(timeoutMs / 1000)}s`
        : (cause?.message ?? message);
    throw networkError(`Failed to download ${url}: ${reason}`);
  }
}

/**
 * @param {string} url
 */
function isHttps(url) {
  return URL.parse(url)?.protocol === 'https:';
}
