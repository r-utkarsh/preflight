import { describe, expect, it, vi, beforeEach } from 'vitest';
import { issue, NOW } from './fixtures';

// --- Forge mocks -------------------------------------------------------------
const requestJira = vi.fn();
const requestTeamworkGraph = vi.fn();
const store = new Map<string, unknown>();

vi.mock('@forge/api', () => ({
  default: { asUser: () => ({ requestJira, requestTeamworkGraph }) },
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), ''),
}));
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => store.get(k),
    set: async (k: string, v: unknown) => void store.set(k, v),
  },
}));

const svc = await import('../src/service');
const actions = await import('../src/actions');
const { briefAdf, briefText } = await import('../src/engine/brief');
const { buildReport } = await import('../src/engine/score');
const { recordRun, HISTORY_LIMIT } = await import('../src/store/history');

const res = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const CLOUD = '7607d59e-650b-4c16-adcf-c19d17c915ac';

function jiraRoutes(routes: Record<string, (init?: { body?: string }) => ReturnType<typeof res>>) {
  requestJira.mockImplementation(async (url: string, init?: { body?: string }) => {
    for (const [prefix, fn] of Object.entries(routes)) if (url.startsWith(prefix)) return fn(init);
    return res(404, {});
  });
}

beforeEach(() => {
  requestJira.mockReset();
  requestTeamworkGraph.mockReset();
  store.clear();
  // Teamwork Graph unavailable by default: proves Jira checks still work without it.
  requestTeamworkGraph.mockResolvedValue({ status: 200, json: async () => ({ errors: [{ message: 'not permitted' }] }) });
});

describe('input validation', () => {
  it('normalises and validates keys', () => {
    expect(svc.requireProjectKey(' scrum ')).toBe('SCRUM');
    expect(svc.requireIssueKey('scrum-12')).toBe('SCRUM-12');
    expect(() => svc.requireProjectKey('SCRUM" OR 1=1')).toThrow(svc.InputError);
    expect(() => svc.requireIssueKey(42)).toThrow(svc.InputError);
  });

  it('resolves scope words and version names without trusting the text', async () => {
    jiraRoutes({ '/rest/api/3/project/SCRUM/versions': () => res(200, [{ id: '10010', name: 'v2.1', released: false }]) });
    await expect(svc.resolveScope('SCRUM', '')).resolves.toEqual({ kind: 'sprint' });
    await expect(svc.resolveScope('SCRUM', 'All open work')).resolves.toEqual({ kind: 'open' });
    await expect(svc.resolveScope('SCRUM', 'V2.1')).resolves.toEqual({ kind: 'version', versionId: '10010' });
    await expect(svc.resolveScope('SCRUM', 'v9" OR project = X')).rejects.toThrow(/Unreleased versions: v2.1/);
  });
});

describe('listScopes', () => {
  it('counts only open work in every scope, so a version never shows more than all open work', async () => {
    const counted: string[] = [];
    jiraRoutes({
      '/rest/api/3/project/SCRUM/versions': () => res(200, [{ id: '10010', name: 'v2.1', released: false }]),
      '/rest/api/3/project/SCRUM': () => res(200, { key: 'SCRUM', name: 'Scrum' }),
      '/rest/api/3/search/approximate-count': (init) => {
        const jql = JSON.parse(init?.body ?? '{}').jql as string;
        counted.push(jql);
        return res(200, { count: jql.includes('fixVersion') ? 3 : jql.includes('openSprints') ? 0 : 5 });
      },
    });
    const { scopes } = await svc.listScopes('SCRUM');
    expect(counted.every((jql) => jql.includes('statusCategory != Done'))).toBe(true);
    expect(scopes.map((s) => [s.id, s.count])).toEqual([
      ['version:10010', 3],
      ['open', 5],
    ]);
  });
});

describe('runScope', () => {
  it('reads Jira, degrades gracefully without the graph and records history', async () => {
    const raw = { id: '10001', key: 'SCRUM-1', fields: { summary: 'S', issuetype: { name: 'Bug' }, priority: { name: 'Highest' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, updated: '2026-12-06T00:00:00.000+0000' } };
    let searchBody: Record<string, unknown> = {};
    jiraRoutes({
      '/rest/api/3/search/jql': (init) => {
        searchBody = JSON.parse(init?.body ?? '{}');
        return res(200, { issues: [raw, { ...raw, id: '10002', key: 'SCRUM-2', fields: { ...raw.fields, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } }] });
      },
    });
    const run = await svc.runScope('SCRUM', { kind: 'open' }, CLOUD, { record: true, now: NOW, accountId: 'acc-1' });
    expect(searchBody.jql).toBe('project = "SCRUM" AND statusCategory != Done ORDER BY priority DESC, updated DESC');
    expect(run.report.checks.find((c) => c.id === 'urgent-bugs')?.items).toHaveLength(2);
    expect(run.report.sources).toEqual({ jira: 'complete', teamworkGraph: 'unavailable' });
    expect(run.report.checks.find((c) => c.id === 'code-evidence')?.status).toBe('not-evaluated');
    expect(run.history).toHaveLength(1);
    expect(JSON.stringify(store.get('history:SCRUM:open:acc-1'))).not.toContain('S"');
  });

  it('follows nextPageToken and caps the scope at 300 items', async () => {
    let calls = 0;
    jiraRoutes({
      '/rest/api/3/search/jql': () => {
        calls += 1;
        const issues = Array.from({ length: 100 }, (_, i) => ({ id: String(calls * 1000 + i), key: `SCRUM-${calls * 1000 + i}`, fields: {} }));
        return res(200, { issues, nextPageToken: 'more' });
      },
    });
    const run = await svc.runScope('SCRUM', { kind: 'open' }, undefined, { record: false, now: NOW });
    expect(calls).toBe(3);
    expect(run.report.totals.total).toBe(300);
    expect(run.report.sources.jira).toBe('truncated');
  });

  it('reads open work first when a version is larger than the cap, and reports the real open total', async () => {
    const queries: string[] = [];
    jiraRoutes({
      '/rest/api/3/search/jql': (init) => {
        const jql = JSON.parse(init?.body ?? '{}').jql as string;
        queries.push(jql);
        const issues = Array.from({ length: 100 }, (_, i) => ({ id: String(queries.length * 1000 + i), key: `SCRUM-${queries.length * 1000 + i}`, fields: { status: { name: 'To Do', statusCategory: { key: 'new' } } } }));
        return res(200, { issues, nextPageToken: 'more' });
      },
      '/rest/api/3/search/approximate-count': () => res(200, { count: 1623 }),
      '/rest/api/3/project/SCRUM/versions': () => res(200, [{ id: '10010', name: 'Alpha', released: false }]),
    });
    const run = await svc.runScope('SCRUM', { kind: 'version', versionId: '10010' }, undefined, { record: false, now: NOW });
    expect(queries.every((q) => q.includes('fixVersion = 10010 AND statusCategory != Done'))).toBe(true);
    expect(run.report.totals).toEqual({ total: 300, open: 300, done: 0, openInScope: 1623 });
    expect(run.report.sources.jira).toBe('truncated');
  });

  it('adds done work after open work when the scope fits, so small scopes keep their full totals', async () => {
    const issue = (key: string, category: string) => ({ id: key.replace(/\D/g, ''), key, fields: { status: { name: category, statusCategory: { key: category } } } });
    jiraRoutes({
      '/rest/api/3/search/jql': (init) => {
        const jql = JSON.parse(init?.body ?? '{}').jql as string;
        if (jql.includes('statusCategory != Done')) return res(200, { issues: [issue('SCRUM-1', 'new'), issue('SCRUM-2', 'indeterminate')] });
        if (jql.includes('statusCategory = Done')) return res(200, { issues: [issue('SCRUM-3', 'done')] });
        return res(400, {});
      },
      '/rest/api/3/project/SCRUM/versions': () => res(200, [{ id: '10010', name: 'v2.1', released: false }]),
    });
    const run = await svc.runScope('SCRUM', { kind: 'version', versionId: '10010' }, undefined, { record: false, now: NOW });
    expect(run.report.totals).toEqual({ total: 3, open: 2, done: 1 });
    expect(run.report.sources.jira).toBe('complete');
  });
});

describe('history', () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 7, 9, 0) + minutes * 60_000).toISOString();

  it(`keeps only the newest ${HISTORY_LIMIT} runs`, async () => {
    for (let i = 0; i < HISTORY_LIMIT + 3; i++) await recordRun('SCRUM', 'open', 'acc-1', { at: at(i * 60), score: i, verdict: 'go', open: 1, failing: 0 });
    const list = store.get('history:SCRUM:open:acc-1') as Array<{ at: string }>;
    expect(list).toHaveLength(HISTORY_LIMIT);
    expect(list[0]?.at).toBe(at(3 * 60));
  });

  it('replaces the last point when the same scope is checked again within 10 minutes', async () => {
    await recordRun('SCRUM', 'open', 'acc-1', { at: at(0), score: 50, verdict: 'hold', open: 9, failing: 4 });
    await recordRun('SCRUM', 'open', 'acc-1', { at: at(4), score: 60, verdict: 'caution', open: 8, failing: 3 });
    const list = await recordRun('SCRUM', 'open', 'acc-1', { at: at(30), score: 70, verdict: 'caution', open: 7, failing: 2 });
    expect(list.map((p) => [p.at, p.score])).toEqual([
      [at(4), 60],
      [at(30), 70],
    ]);
  });

  it('keeps each viewer\'s history separate, so counts from a wider view never reach a narrower one', async () => {
    await recordRun('SCRUM', 'open', 'wide-view', { at: '1', score: 40, verdict: 'hold', open: 12, failing: 3 });
    const narrow = await recordRun('SCRUM', 'open', 'narrow-view', { at: '2', score: 90, verdict: 'go', open: 4, failing: 0 });
    expect(narrow).toEqual([{ at: '2', score: 90, verdict: 'go', open: 4, failing: 0 }]);
  });

  it('stores nothing without a valid viewer id', async () => {
    await expect(recordRun('SCRUM', 'open', undefined, { at: '1', score: 1, verdict: 'go', open: 1, failing: 0 })).resolves.toEqual([]);
    await expect(recordRun('SCRUM', 'open', 'bad:id with space', { at: '1', score: 1, verdict: 'go', open: 1, failing: 0 })).resolves.toEqual([]);
    expect(store.size).toBe(0);
  });
});

describe('brief', () => {
  it('summarises verdict, score and the top failing checks with capped keys', () => {
    const issues = Array.from({ length: 7 }, () => issue({ assigneeId: null, assigneeName: null }));
    const report = buildReport(issues, { read: false, hasAnyData: false, byKey: {} }, { now: NOW }, { truncated: false, graph: 'skipped' });
    const text = briefText({ scopeLabel: 'v2.1', projectKey: 'SCRUM', report });
    expect(text).toMatch(/^Preflight: Caution \(82\/100\) for SCRUM · v2.1/);
    expect(text).toContain('Unowned work 7:');
    expect(text).toContain('and 2 more');
    const adf = briefAdf({ scopeLabel: 'v2.1', projectKey: 'SCRUM', report });
    expect(adf).toMatchObject({ type: 'doc', version: 1 });
  });

  it('says how much of a large scope was checked', () => {
    const issues = Array.from({ length: 3 }, () => issue());
    const report = buildReport(issues, { read: false, hasAnyData: false, byKey: {} }, { now: NOW }, { truncated: true, graph: 'skipped', openInScope: 1623 });
    expect(report.totals.openInScope).toBe(1623);
    expect(briefText({ scopeLabel: 'Alpha', projectKey: 'SCRUM', report })).toContain('Checked the first 3 of 1,623 open work items.');
  });
});

describe('actions', () => {
  it('returns a friendly error instead of throwing for bad input', async () => {
    await expect(actions.checkScopeAction({ projectKey: '../../admin' })).resolves.toEqual({
      error: 'That is not a valid Jira space (project) key, for example SCRUM.',
    });
  });

  it('falls back to the work item open in Jira', async () => {
    jiraRoutes({
      '/rest/api/3/issue/SCRUM-5': () => res(200, { id: '10005', key: 'SCRUM-5', fields: { summary: 'Checkout', issuetype: { name: 'Story' }, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { accountId: 'a1', displayName: 'Ana' }, updated: new Date().toISOString(), description: 'x'.repeat(60), project: { key: 'SCRUM' } } }),
    });
    const out = (await actions.checkWorkItemAction({ context: { cloudId: CLOUD, jira: { issueKey: 'SCRUM-5' } } })) as { item: { key: string }; state: string };
    expect(out.item.key).toBe('SCRUM-5');
    expect(out.state).toBe('clear');
  });

  it('maps Jira permission errors to a safe message', async () => {
    jiraRoutes({ '/rest/api/3/project/SCRUM': () => res(403, { errorMessages: ['internal detail'] }) });
    const out = await actions.listScopesAction({ projectKey: 'SCRUM' });
    expect(out).toEqual({ error: 'You do not have permission to see that in Jira.' });
  });
});

describe('post brief', () => {
  const issueBody = (key: string, project: string) =>
    res(200, { id: '10009', key, fields: { summary: 'Release', issuetype: { name: 'Task' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, project: { key: project } } });

  function routesFor(posted: string[]) {
    jiraRoutes({
      '/rest/api/3/issue/PUB-1/comment': () => {
        posted.push('PUB-1');
        return res(201, { id: 'c1' });
      },
      '/rest/api/3/issue/SECRET-1/comment': () => {
        posted.push('SECRET-1');
        return res(201, { id: 'c2' });
      },
      '/rest/api/3/issue/PUB-1': () => issueBody('PUB-1', 'PUB'),
      '/rest/api/3/issue/SECRET-1': () => issueBody('SECRET-1', 'SECRET'),
      '/rest/api/3/search/jql': () => res(200, { issues: [] }),
      '/rest/api/3/search/approximate-count': () => res(200, { count: 0 }),
      '/rest/api/3/project/PUB/versions': () => res(200, []),
      '/rest/api/3/project/SECRET/versions': () => res(200, []),
    });
  }

  it('describes the target work item\'s own space when no space is given, even if the user is viewing another space', async () => {
    const posted: string[] = [];
    routesFor(posted);
    const out = (await actions.postBriefAction({ targetIssueKey: 'PUB-1', context: { cloudId: CLOUD, jira: { projectKey: 'SECRET' } } })) as { brief: string };
    expect(posted).toEqual(['PUB-1']);
    expect(out.brief).toContain('for PUB');
    expect(out.brief).not.toContain('SECRET');
  });

  it('refuses to post one space\'s brief on a work item in another space', async () => {
    const posted: string[] = [];
    routesFor(posted);
    const out = await actions.postBriefAction({ targetIssueKey: 'PUB-1', projectKey: 'SECRET', context: { cloudId: CLOUD } });
    expect(out).toEqual({ error: 'A readiness brief can only be posted on a work item in the same space. PUB-1 is in PUB, not SECRET.' });
    expect(posted).toEqual([]);
  });

  it('does not write run history, even when the viewer is known', async () => {
    routesFor([]);
    await actions.postBriefAction({ targetIssueKey: 'PUB-1', context: { cloudId: CLOUD, accountId: 'acc-1' } });
    expect(store.size).toBe(0);
  });
});

describe('resolvers', () => {
  // Capture resolver definitions without the Forge runtime.
  const defs = new Map<string, (req: { payload?: unknown; context?: unknown }) => Promise<unknown>>();
  vi.doMock('@forge/resolver', () => ({
    default: class {
      define(name: string, fn: (req: { payload?: unknown; context?: unknown }) => Promise<unknown>) {
        defs.set(name, fn);
      }
      getDefinitions() {
        return {};
      }
    },
  }));

  it('records history under the platform context viewer, ignoring any viewer id in the payload', async () => {
    vi.resetModules();
    await import('../src/resolvers');
    jiraRoutes({
      '/rest/api/3/search/jql': () => res(200, { issues: [] }),
      '/rest/api/3/project/SCRUM/versions': () => res(200, []),
    });
    const runScope = defs.get('runScope')!;
    const out = (await runScope({
      payload: { scopeId: 'open', accountId: 'attacker' },
      context: { cloudId: CLOUD, accountId: 'viewer-1', extension: { project: { key: 'SCRUM' } } },
    })) as { ok: boolean };
    expect(out.ok).toBe(true);
    expect([...store.keys()]).toEqual(['history:SCRUM:open:viewer-1']);
  });

  it('takes the project from the platform context, not the payload', async () => {
    vi.resetModules();
    await import('../src/resolvers');
    let jql = '';
    jiraRoutes({
      '/rest/api/3/search/jql': (init) => {
        jql = JSON.parse(init?.body ?? '{}').jql;
        return res(200, { issues: [] });
      },
      '/rest/api/3/project/SCRUM/versions': () => res(200, []),
    });
    await defs.get('runScope')!({
      payload: { scopeId: 'open', projectKey: 'SECRET' },
      context: { accountId: 'viewer-1', extension: { project: { key: 'SCRUM' } } },
    });
    expect(jql).toContain('project = "SCRUM"');
  });
});

