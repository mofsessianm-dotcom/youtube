import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { resolveFromRoot } from '@tbbe/core';
import { createDb } from '@tbbe/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ManagedProcess, REPO_ROOT } from '../../../test/setup/processes';

/**
 * Milestone 0 gate, point 5: the dashboard shows all of the above. Builds the app, starts the
 * real server (Next + Bull Board) on 127.0.0.1 and a free port, and reads the pages the
 * engine gate's episodes produced. Run `pnpm test:gate:engine` first (`pnpm test:gate` runs
 * both).
 */

interface GateEpisodes {
  ok: { id: string; slug: string };
  budget: { id: string; slug: string };
}

function freePort(): Promise<number> {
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
function text(html: string): string {
  return html
    .replace(/<!--.*?-->/gs, '')
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

describe('Milestone 0 gate (dashboard)', () => {
  let episodes: GateEpisodes;
  let server: ManagedProcess;
  let base: string;
  let address: { address: string; port: number };

  beforeAll(async () => {
    const rerun = 'Run `pnpm test:gate` (engine then dashboard) instead of this suite alone.';
    const file = path.join(resolveFromRoot(process.env.DATA_DIR!), 'gate-episodes.json');
    if (!existsSync(file)) throw new Error(`No gate episodes recorded. ${rerun}`);
    episodes = JSON.parse(readFileSync(file, 'utf8')) as GateEpisodes;
    // Another suite (integration, or the engine gate run again) resets the shared test database.
    const db = createDb(process.env.DATABASE_URL!, { max: 1 });
    try {
      const found = await db.episode.count({
        where: { id: { in: [episodes.ok.id, episodes.budget.id] } },
      });
      if (found !== 2) {
        throw new Error(`The gate episodes are no longer in the test database. ${rerun}`);
      }
    } finally {
      await db.$disconnect();
    }

    execFileSync('pnpm', ['--filter', '@tbbe/web', 'build'], { cwd: REPO_ROOT, stdio: 'pipe' });
    const port = await freePort();
    server = new ManagedProcess('web', 'server.ts', {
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
    address = ready.address as { address: string; port: number };
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await server?.stop();
  });

  const get = async (route: string) => {
    const response = await fetch(base + route);
    return { status: response.status, html: await response.text() };
  };

  it('listens on 127.0.0.1 only', async () => {
    expect(address.address).toBe('127.0.0.1');
    const external = Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => i!.address);
    for (const ip of external) {
      await expect(fetch(`http://${ip}:${address.port}/episodes`)).rejects.toThrow();
    }
  });

  it('/episodes lists both episodes with status, current stage and spend against the cap', async () => {
    const { status, html } = await get('/episodes');
    expect(status).toBe(200);
    const page = text(html);
    expect(page).toContain(`${episodes.ok.slug} selftest completed selftest.c $0.0054 / $10.00`);
    expect(page).toContain(
      `${episodes.budget.slug} selftest paused_budget selftest.a $0.0000 / $0.01`,
    );
  });

  it('/episodes/[id] shows the timeline, the retry, the crash, the reuse and the cost entry', async () => {
    const { status, html } = await get(`/episodes/${episodes.ok.id}`);
    expect(status).toBe(200);
    const page = text(html);
    expect(page).toContain('selftest.a reused paid 1 execution, reused 1×');
    expect(page).toContain('selftest.b reused 2 executions, reused 1×');
    expect(page).toContain('selftest.c succeeded 2 executions');
    expect(page).toContain('RetryableError: Simulated HTTP 503 from a flaky provider');
    expect(page).toContain('Interrupted: the worker stopped while this attempt was running');
    expect(page).toMatch(/output of attempt 1 \(\S+\), not run again/);
    expect(page).toMatch(/output of attempt 2 \(\S+\), not run again/);
    expect(page).toContain('selftest.a mock claude-sonnet-5-5 input_tokens 1,200 $0.002400');
    expect(page).toContain('selftest.a mock claude-sonnet-5-5 output_tokens 300 $0.003000');
    expect(page).toContain('Total $0.005400');
    expect(page).toContain('$0.0054 spent of $10.00 cap');
  });

  it('/episodes/[id] shows the budget pause', async () => {
    const page = text((await get(`/episodes/${episodes.budget.id}`)).html);
    expect(page).toContain('Paused: budget cap reached.');
    expect(page).toContain('would exceed the $0.0100 cap. Paused before spending.');
    expect(page).toContain('No spend recorded.');
  });

  it('stored outputs open from the run table', async () => {
    const html = (await get(`/episodes/${episodes.ok.id}`)).html;
    const links = [...html.matchAll(/href="(\/api\/storage\/[^"]+selftest\.c[^"]+output\.json)"/g)];
    expect(links.length).toBeGreaterThan(0);
    const response = await fetch(base + links[0]![1]);
    expect(response.headers.get('content-type')).toMatch(/application\/json/);
    expect(await response.json()).toMatchObject({ bChecked: true, cRanForMs: 6000 });
    expect((await fetch(`${base}/api/storage/..%2F..%2Fetc%2Fpasswd`)).status).toBe(400);
  });

  it('/admin/queues serves Bull Board with the stage jobs', async () => {
    const { status, html } = await get('/admin/queues');
    expect(status).toBe(200);
    expect(html).toContain('<title>TBBE queues</title>');
    const api = (await (await fetch(`${base}/admin/queues/api/queues`)).json()) as {
      queues: { name: string; counts: Record<string, number> }[];
    };
    const stages = api.queues.find((q) => q.name === 'stages');
    expect(stages).toBeDefined();
    expect(stages!.counts.completed).toBeGreaterThanOrEqual(4);
  });
});
