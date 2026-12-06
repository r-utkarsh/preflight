import { describe, expect, it, vi, beforeEach } from 'vitest';

const requestTeamworkGraph = vi.fn();
vi.mock('@forge/api', () => ({
  default: { asUser: () => ({ requestTeamworkGraph }) },
}));

const { twg, twgAll, workItemAri } = await import('../src/twg/client');

const ok = (data: unknown) => ({ status: 200, json: async () => ({ data }) });
const errs = (message: string, classification = 'DataFetchingException') => ({
  status: 200,
  json: async () => ({ errors: [{ message, extensions: { classification } }] }),
});
const page = (field: string, nodes: unknown[], hasNextPage: boolean, endCursor: string | null = null) =>
  ok({ [field]: { edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage, endCursor } } });

beforeEach(() => {
  requestTeamworkGraph.mockReset();
  vi.useRealTimers();
});

describe('twg', () => {
  it('names the operation with the preflight_ prefix', async () => {
    requestTeamworkGraph.mockResolvedValue(ok({ x: 1 }));
    const r = await twg('linkedPulls', 'query OP($id: ID!) { x }', { id: '1' });
    expect(r).toMatchObject({ ok: true, data: { x: 1 } });
    const [query, vars, opName] = requestTeamworkGraph.mock.calls[0]!;
    expect(opName).toBe('preflight_linkedPulls');
    expect(query).toContain('query preflight_linkedPulls(');
    expect(vars).toEqual({ id: '1' });
  });

  it('rejects operation names shorter than four characters', async () => {
    await expect(twg('get', 'query OP { x }', {})).rejects.toThrow(/operation name/);
  });

  it('treats HTTP 200 with errors as a failure', async () => {
    requestTeamworkGraph.mockResolvedValue(errs('You must set an operation name'));
    const r = await twg('linkedPulls', 'query OP { x }', {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain('DataFetchingException');
    expect(requestTeamworkGraph).toHaveBeenCalledTimes(1);
  });

  it('retries rate-limit errors at most twice', async () => {
    requestTeamworkGraph.mockResolvedValue(errs('slow down', 'RATE_LIMIT_EXCEEDED'));
    const r = await twg('linkedPulls', 'query OP { x }', {}, { baseDelayMs: 0 });
    expect(r.ok).toBe(false);
    expect(requestTeamworkGraph).toHaveBeenCalledTimes(3);
  });

  it('recovers after a transient failure', async () => {
    requestTeamworkGraph.mockResolvedValueOnce({ status: 503, json: async () => ({}) }).mockResolvedValueOnce(ok({ x: 2 }));
    const r = await twg('linkedPulls', 'query OP { x }', {}, { baseDelayMs: 0 });
    expect(r).toMatchObject({ ok: true, data: { x: 2 } });
  });

  it('never throws when the request itself throws', async () => {
    requestTeamworkGraph.mockRejectedValue(new Error('network down'));
    const r = await twg('linkedPulls', 'query OP { x }', {}, { baseDelayMs: 0 });
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toContain('network down');
  });
});

describe('twgAll', () => {
  it('follows pages while hasNextPage is true, even after a short page', async () => {
    requestTeamworkGraph
      .mockResolvedValueOnce(page('f', [{ id: 1 }], true, 'c1'))
      .mockResolvedValueOnce(page('f', [{ id: 2 }, { id: 3 }], false));
    const r = await twgAll('linkedPulls', 'query OP { f }', {}, 'f');
    expect(r).toEqual({ ok: true, complete: true, nodes: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    expect(requestTeamworkGraph.mock.calls[0]![1]).toMatchObject({ first: 25, after: null });
    expect(requestTeamworkGraph.mock.calls[1]![1]).toMatchObject({ first: 25, after: 'c1' });
  });

  it('stops at maxPages and reports incomplete', async () => {
    requestTeamworkGraph.mockResolvedValue(page('f', [{ id: 1 }], true, 'c'));
    const r = await twgAll('linkedPulls', 'query OP { f }', {}, 'f', 2);
    expect(r).toMatchObject({ ok: true, complete: false });
    expect(requestTeamworkGraph).toHaveBeenCalledTimes(2);
  });

  it('keeps rows already read when a later page fails', async () => {
    requestTeamworkGraph.mockResolvedValueOnce(page('f', [{ id: 1 }], true, 'c')).mockResolvedValueOnce(errs('boom'));
    const r = await twgAll('linkedPulls', 'query OP { f }', {}, 'f');
    expect(r).toMatchObject({ ok: true, complete: false, nodes: [{ id: 1 }] });
  });

  it('fails when the connection is missing', async () => {
    requestTeamworkGraph.mockResolvedValue(ok({ other: {} }));
    const r = await twgAll('linkedPulls', 'query OP { f }', {}, 'f');
    expect(r).toMatchObject({ ok: false, complete: false, nodes: [] });
  });

  it('skips null nodes', async () => {
    requestTeamworkGraph.mockResolvedValue(page('f', [null, { id: 1 }], false));
    const r = await twgAll('linkedPulls', 'query OP { f }', {}, 'f');
    expect(r.nodes).toEqual([{ id: 1 }]);
  });
});

describe('ARIs', () => {
  it('builds a Jira work item ARI and validates its parts', () => {
    expect(workItemAri('7607d59e-650b-4c16-adcf-c19d17c915ac', '10001')).toBe(
      'ari:cloud:jira:7607d59e-650b-4c16-adcf-c19d17c915ac:issue/10001',
    );
    expect(() => workItemAri('bad cloud', '1')).toThrow();
    expect(() => workItemAri('7607d59e-650b-4c16-adcf-c19d17c915ac', '1/2')).toThrow();
  });
});
