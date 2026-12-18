import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { resolveFromRoot } from '@tbbe/core';
import { createDb, type Db } from '@tbbe/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ManagedProcess } from '../../../test/setup/processes';
import { startDashboard, text } from '../../../test/setup/web-server';

/**
 * Milestone 1 gate, the dashboard part: /topics shows the shortlist, the research page shows
 * the sources by tier, the script page shows claims by verdict with lint and the decision
 * buttons, and approving there completes the episode with its Claude spend on the episode
 * page. Reads the episodes apps/worker/test/m1.gate.test.ts recorded; run `pnpm test:gate`.
 * The approval changes them, so a second run needs the engine gate again.
 */

interface M1GateEpisodes {
  script: { id: string; slug: string };
  search: { id: string; slug: string };
}

const rerun = 'Run `pnpm test:gate` (engine then dashboard) instead of this suite alone.';

describe('Milestone 1 gate (dashboard)', () => {
  let episodes: M1GateEpisodes;
  let db: Db;
  let server: ManagedProcess;
  let base: string;

  const get = async (route: string) => {
    const response = await fetch(base + route);
    return { status: response.status, html: await response.text() };
  };
  const post = (route: string, body: unknown, origin: string | null = base) =>
    fetch(base + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const file = path.join(resolveFromRoot(process.env.DATA_DIR!), 'm1-gate-episodes.json');
    if (!existsSync(file)) throw new Error(`No M1 gate episodes recorded. ${rerun}`);
    episodes = JSON.parse(readFileSync(file, 'utf8')) as M1GateEpisodes;
    db = createDb(process.env.DATABASE_URL!, { max: 2 });
    const [script, search] = await Promise.all([
      db.episode.findUnique({ where: { id: episodes.script.id } }),
      db.episode.findUnique({ where: { id: episodes.search.id } }),
    ]);
    if (
      script?.status !== 'awaiting_script_approval' ||
      search?.status !== 'awaiting_topic_approval'
    ) {
      throw new Error(`The M1 gate episodes are gone or already decided. ${rerun}`);
    }
    ({ server, base } = await startDashboard());
  });

  afterAll(async () => {
    await server?.stop();
    await db?.$disconnect();
  });

  it('/topics shows the five candidates with scores, logline, decisive moment, competing videos and sourceability', async () => {
    const { status, html } = await get('/topics');
    expect(status).toBe(200);
    const shortlisted = await db.topicCandidate.findMany({
      where: { episodeId: episodes.search.id, status: 'shortlisted' },
    });
    expect(shortlisted).toHaveLength(5);
    for (const c of shortlisted) expect(html).toContain(`data-candidate="${c.id}"`);
    const page = text(html);
    for (const c of shortlisted) {
      expect(page).toContain(c.logline);
      expect(page).toContain(`Decisive moment: ${c.decisiveMoment}`);
    }
    expect(page.match(/Pick this topic/g)).toHaveLength(5);
    expect(page.match(/Competing videos \(median outlier ratio/g)).toHaveLength(5);
    expect(page).toMatch(/Public company on EDGAR|Quick search found/);
    expect(html).toContain('href="https://www.youtube.com/watch?v=');
  });

  it('/episodes/[id]/research shows at least 8 sources by tier, with excerpts and working snapshots', async () => {
    const { status, html } = await get(`/episodes/${episodes.script.id}/research`);
    expect(status).toBe(200);
    const page = text(html);
    const tier1 = Number(/Tier 1 \((\d+)\)/.exec(page)?.[1]);
    expect(tier1).toBeGreaterThanOrEqual(3);
    expect(html.match(/data-source="/g)!.length).toBeGreaterThanOrEqual(8);
    expect(html.match(/data-excerpt="/g)!.length).toBeGreaterThanOrEqual(8);
    expect(page).toMatch(/\d+ quotes rejected as not verbatim \(never stored\)/);
    expect(page).toMatch(/cited by c\d+/);
    const snapshot = /href="(\/api\/storage\/episodes\/[^"]+)"/.exec(html)?.[1];
    expect(snapshot).toBeDefined();
    const response = await fetch(base + snapshot!.replace(/&amp;/g, '&'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
  });

  it('/episodes/[id]/script shows the script with claims by verdict, the lint report and the decision buttons', async () => {
    const { status, html } = await get(`/episodes/${episodes.script.id}/script`);
    expect(status).toBe(200);
    const page = text(html);
    expect(html).toContain('data-lint="passed"');
    expect(html).toContain('data-gate="gate.script"');
    expect(page).toContain('Approve script');
    expect(page).toContain('Request changes');
    expect(page).toContain('Edit script');
    expect(html.match(/data-marker="/g)!.length).toBeGreaterThan(5);
    expect(html).toContain('data-verdict="supported"');
    expect(html).not.toContain('data-verdict="contradicted"');
    expect(page).toMatch(/Version 2 by ai · 1,[5-7]\d\d words/);

    // The draft, with the planted claim the fact-check contradicted.
    const draft = await get(`/episodes/${episodes.script.id}/script?v=1`);
    expect(draft.html).toContain('data-verdict="contradicted"');
    expect(text(draft.html)).toContain('You are viewing version 1, not the latest');
    expect(draft.html).not.toContain('data-gate="gate.script"');
  });

  it('the dashboard refuses a stale edit, a cross-site request and a change request without notes', async () => {
    const v1 = await db.scriptVersion.findFirstOrThrow({
      where: { episodeId: episodes.script.id, version: 1 },
    });
    const stale = await post(`/api/episodes/${episodes.script.id}/script`, {
      basedOnVersionId: v1.id,
      paragraphs: [],
      claims: [],
    });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toMatch(
      /changed since you opened it/,
    );
    const crossSite = await post(
      `/api/episodes/${episodes.script.id}/gate`,
      { gate: 'gate.script', decision: 'approved' },
      'https://evil.example',
    );
    expect(crossSite.status).toBe(403);
    const noNotes = await post(`/api/episodes/${episodes.script.id}/gate`, {
      gate: 'gate.script',
      decision: 'changes_requested',
    });
    expect(noNotes.status).toBe(409);
    const episode = await db.episode.findUniqueOrThrow({ where: { id: episodes.script.id } });
    expect(episode.status).toBe('awaiting_script_approval');
  });

  it('approving in the dashboard completes the episode; its page shows cost per stage and the Claude spend', async () => {
    const approve = await post(`/api/episodes/${episodes.script.id}/gate`, {
      gate: 'gate.script',
      decision: 'approved',
    });
    expect(approve.status).toBe(200);
    const episode = await db.episode.findUniqueOrThrow({ where: { id: episodes.script.id } });
    expect(episode.status).toBe('completed');
    expect(episode.approvedScriptVersionId).not.toBeNull();
    expect(await db.approval.count({ where: { episodeId: episode.id, gate: 'script' } })).toBe(1);

    const script = text((await get(`/episodes/${episode.id}/script`)).html);
    expect(script).toContain("Approved: this is the episode's script.");

    const { html } = await get(`/episodes/${episode.id}`);
    const claude = Number(/data-claude-spend="([\d.]+)"/.exec(html)?.[1]);
    expect(claude).toBeGreaterThan(0);
    expect(claude).toBeLessThan(8);
    for (const stage of [
      'topic.discover',
      'topic.score',
      'research.plan',
      'research.collect',
      'script.draft',
      'script.factcheck',
      'script.revise',
    ]) {
      expect(html).toContain(`data-stage-cost="${stage}"`);
    }
    const page = text(html);
    expect(page).toContain('completed');
    expect(page).toMatch(/Claude spend: \$\d+\.\d{4} \(target under \$8\.00\)/);
  });
});
