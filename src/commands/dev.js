import { EXIT } from '../lib/constants.js';
import { info } from '../lib/logger.js';
import { loadShopEnv, run } from '../lib/process.js';
import { assertInShop, detectServerLayout } from '../lib/project.js';

/**
 * Command line that starts a shop's development server. Neither form uses
 * `npm run dev`, which wraps 1Password `op run`.
 *
 * @param {'remix' | 'react-router'} layout From {@link detectServerLayout}
 * @param {string} port
 * @returns {{ command: string, args: string[] }}
 */
export function devServerCommand(layout, port) {
  if (layout === 'remix') {
    // server.js reads PORT from the environment.
    return { command: 'npm', args: ['run', 'dev:server'] };
  }
  return {
    command: 'npx',
    args: ['react-router', 'dev', '--port', port, '--host'],
  };
}

/**
 * @param {{ cwd?: string, port?: string | number }} args
 */
export async function devCommand(args = {}) {
  const shopRoot = assertInShop(args.cwd ?? process.cwd());
  const env = loadShopEnv(shopRoot);
  const port = String(args.port ?? process.env.PORT ?? '3000');
  const { command, args: commandArgs } = devServerCommand(
    detectServerLayout(shopRoot),
    port
  );

  info(`Starting dev server in ${shopRoot} (port ${port})…`);
  const code = await run(command, commandArgs, {
    cwd: shopRoot,
    env: { ...env, PORT: port },
  });
  process.exit(code === 130 ? EXIT.SIGINT : code);
}
