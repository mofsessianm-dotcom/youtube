import net from 'node:net';
import path from 'node:path';
import { ManagedProcess, REPO_ROOT } from './processes';

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Page text without tags or React's comment separators, whitespace collapsed. */
export function text(html: string): string {
  return html
    .replace(/<!--.*?-->/gs, '')
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');
}

/**
 * Starts the built dashboard (Next + Bull Board, production mode) on 127.0.0.1 and a free
 * port. The build itself runs once, in test/setup/build-web.ts.
 */
export async function startDashboard(): Promise<{
  server: ManagedProcess;
  base: string;
  address: { address: string; port: number };
}> {
  const port = await freePort();
  const server = new ManagedProcess('web', 'server.ts', {
    cwd: path.join(REPO_ROOT, 'apps/web'),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      WEB_HOST: '127.0.0.1',
      WEB_PORT: String(port),
      LOG_LEVEL: 'info',
      LOG_PRETTY: 'false',
    },
  });
  const ready = await server.waitForLog('dashboard on');
  return {
    server,
    base: `http://127.0.0.1:${port}`,
    address: ready.address as { address: string; port: number },
  };
}
