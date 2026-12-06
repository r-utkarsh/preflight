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
    const run = await svc.runScope('SCRUM', { kind: 'open' }, CLOUD, { record: true, now: NOW });
    expect(searchBody.jql).toBe('project = "SCRUM" AND statusCategory != Done ORDER BY priority DESC, updated DESC');
    expect(run.report.checks.find((c) => c.id === 'urgent-bugs')?.items).toHaveLength(2);
    expect(run.report.sources).toEqual({ jira: 'complete', teamworkGraph: 'unavailable' });
    expect(run.report.checks.find((c) => c.id === 'code-evidence')?.status).toBe('not-evaluated');
    expect(run.history).toHaveLength(1);
    expect(JSON.stringify(store.get('history:SCRUM:open'))).not.toContain('S"');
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
});

describe('history', () => {
  it(`keeps only the newest ${HISTORY_LIMIT} runs`, async () => {
    for (let i = 0; i < HISTORY_LIMIT + 3; i++) await recordRun('SCRUM', 'open', { at: String(i), score: i, verdict: 'go', open: 1, failing: 0 });
    const list = store.get('history:SCRUM:open') as Array<{ at: string }>;
    expect(list).toHaveLength(HISTORY_LIMIT);
    expect(list[0]?.at).toBe('3');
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

