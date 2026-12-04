import { describe, expect, it } from 'vitest';

import { devServerCommand } from '../src/commands/dev.js';

describe('devServerCommand', () => {
  it('runs the Remix server through npm run dev:server', () => {
    expect(devServerCommand('remix', '4000')).toEqual({
      command: 'npm',
      args: ['run', 'dev:server'],
    });
  });

  it('runs the React Router dev server on the port for older shops', () => {
    expect(devServerCommand('react-router', '4000')).toEqual({
      command: 'npx',
      args: ['react-router', 'dev', '--port', '4000', '--host'],
    });
  });
});
