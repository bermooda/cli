import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadFile } from '../src/lib/fetch.js';

describe('downloadFile', () => {
  const url = 'https://example.com/a.tgz';
  const target = () => join(mkdtempSync(join(tmpdir(), 'dl-')), 'a.tgz');

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes the response to the file', async () => {
    vi.stubGlobal('fetch', async () => new Response('data'));
    const dest = target();
    expect(await downloadFile(url, dest)).toEqual({ ok: true, status: 200 });
    expect(readFileSync(dest, 'utf8')).toBe('data');
  });

  it('reports an HTTP error without writing', async () => {
    vi.stubGlobal('fetch', async () => new Response('no', { status: 404 }));
    const dest = target();
    expect(await downloadFile(url, dest)).toEqual({ ok: false, status: 404 });
    expect(existsSync(dest)).toBe(false);
  });

  it('gives up on a response that stalls', async () => {
    vi.stubGlobal('fetch', async (_url, { signal }) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('partial'));
          signal.addEventListener('abort', () =>
            controller.error(signal.reason)
          );
        },
      });
      return new Response(body);
    });
    await expect(
      downloadFile(url, target(), { timeoutMs: 50 })
    ).rejects.toMatchObject({
      message: expect.stringMatching(/no complete response/),
      exitCode: 2,
    });
  });

  it('refuses plain HTTP, also after a redirect', async () => {
    const fetchMock = vi.fn(async () => {
      const res = new Response('data');
      Object.defineProperty(res, 'url', { value: 'http://example.com/a.tgz' });
      return res;
    });
    vi.stubGlobal('fetch', fetchMock);
    const dest = target();

    await expect(
      downloadFile('http://example.com/a.tgz', dest)
    ).rejects.toThrow(/HTTPS/);
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(downloadFile(url, dest)).rejects.toThrow(/not HTTPS/);
    expect(existsSync(dest)).toBe(false);
  });
});
