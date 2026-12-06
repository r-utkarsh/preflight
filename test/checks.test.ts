import { describe, expect, it } from 'vitest';
import { runChecks } from '../src/engine/checks';
import type { CheckResult } from '../src/engine/types';
import { issue, NOW, NO_GRAPH } from './fixtures';

const byId = (results: CheckResult[], id: string) => {
  const r = results.find((c) => c.id === id);
  if (!r) throw new Error(`missing check ${id}`);
  return r;
};

describe('runChecks', () => {
  it('passes every check for a healthy scope', () => {
    const issues = [issue({ assigneeId: 'a' }), issue({ assigneeId: 'b' }), issue({ assigneeId: 'c' })];
    const results = runChecks(issues, NO_GRAPH, { now: NOW });
    expect(results.filter((r) => r.status === 'fail')).toEqual([]);
  });

  it('flags open work blocked by an unresolved item, and ignores done blockers', () => {
    const blocked = issue({
      links: [{ type: 'Blocks', direction: 'inward', relation: 'is blocked by', key: 'SCRUM-900', statusCategory: 'indeterminate' }],
    });
    const fine = issue({
      links: [{ type: 'Blocks', direction: 'inward', relation: 'is blocked by', key: 'SCRUM-901', statusCategory: 'done' }],
    });
    const outward = issue({
      links: [{ type: 'Blocks', direction: 'outward', relation: 'blocks', key: 'SCRUM-902', statusCategory: 'new' }],
    });
    const r = byId(runChecks([blocked, fine, outward], NO_GRAPH, { now: NOW }), 'blocked');
    expect(r.status).toBe('fail');
    expect(r.items.map((i) => i.key)).toEqual([blocked.key]);
    expect(r.items[0]?.detail).toContain('SCRUM-900');
  });

  it('labels a blocker the viewer cannot see', () => {
    const blocked = issue({
      links: [{ type: 'Blocks', direction: 'inward', relation: 'is blocked by', key: 'OPS-1', statusCategory: 'unknown' }],
    });
    const r = byId(runChecks([blocked], NO_GRAPH, { now: NOW }), 'blocked');
    expect(r.items[0]?.detail).toContain('status not visible');
  });

  it('does not flag done work as blocked', () => {
    const done = issue({
      statusCategory: 'done',
      links: [{ type: 'Blocks', direction: 'inward', relation: 'is blocked by', key: 'X-1', statusCategory: 'new' }],
    });
    expect(byId(runChecks([done], NO_GRAPH, { now: NOW }), 'blocked').status).toBe('pass');
  });

  it('flags overdue open work only', () => {
    const late = issue({ dueDate: '2026-12-01' });
    const today = issue({ dueDate: '2026-12-07' });
    const doneLate = issue({ dueDate: '2026-11-01', statusCategory: 'done' });
    const r = byId(runChecks([late, today, doneLate], NO_GRAPH, { now: NOW }), 'overdue');
    expect(r.items.map((i) => i.key)).toEqual([late.key]);
    expect(r.items[0]?.detail).toContain('6 days');
  });

  it('flags open bugs with Highest or High priority', () => {
    const bug = issue({ issueType: 'Bug', priority: 'Highest' });
    const lowBug = issue({ issueType: 'Bug', priority: 'Low' });
    const highStory = issue({ issueType: 'Story', priority: 'High' });
    const r = byId(runChecks([bug, lowBug, highStory], NO_GRAPH, { now: NOW }), 'urgent-bugs');
    expect(r.items.map((i) => i.key)).toEqual([bug.key]);
  });

  it('flags unassigned open work', () => {
    const nobody = issue({ assigneeId: null, assigneeName: null });
    const r = byId(runChecks([nobody, issue()], NO_GRAPH, { now: NOW }), 'unowned');
    expect(r.items.map((i) => i.key)).toEqual([nobody.key]);
  });

  it('flags in-progress work not updated for 5 days or more', () => {
    const stale = issue({ updated: '2026-12-01T09:00:00Z' });
    const todo = issue({ statusCategory: 'new', updated: '2026-11-01T09:00:00Z' });
    const r = byId(runChecks([stale, todo, issue()], NO_GRAPH, { now: NOW }), 'stalled');
    expect(r.items.map((i) => i.key)).toEqual([stale.key]);
    expect(r.items[0]?.detail).toContain('6 days');
  });

  it('flags load concentration above 40% when 5+ items are open', () => {
    const heavy = [1, 2, 3].map(() => issue({ assigneeId: 'x', assigneeName: 'Alex' }));
    const rest = [issue({ assigneeId: 'y' }), issue({ assigneeId: 'z' })];
    const r = byId(runChecks([...heavy, ...rest], NO_GRAPH, { now: NOW }), 'load');
    expect(r.status).toBe('fail');
    expect(r.note).toContain('Alex');
    expect(r.note).toContain('60%');
  });

  it('does not judge load for fewer than 5 open items', () => {
    const few = [1, 2, 3].map(() => issue({ assigneeId: 'x' }));
    expect(byId(runChecks(few, NO_GRAPH, { now: NOW }), 'load').status).toBe('pass');
  });

  it('flags thin stories and tasks but not bugs or epics', () => {
    const thin = issue({ descriptionLength: 5 });
    const thinBug = issue({ issueType: 'Bug', descriptionLength: 0 });
    const r = byId(runChecks([thin, thinBug], NO_GRAPH, { now: NOW }), 'thin-definition');
    expect(r.items.map((i) => i.key)).toEqual([thin.key]);
  });

  it('reports code evidence as not evaluated when the graph was not read', () => {
    const r = byId(runChecks([issue()], NO_GRAPH, { now: NOW }), 'code-evidence');
    expect(r.status).toBe('not-evaluated');
    expect(r.note).toMatch(/Teamwork Graph/);
  });

  it('reports code evidence as not evaluated when the site has no development data', () => {
    const r = byId(
      runChecks([issue()], { read: true, hasAnyData: false, byKey: {} }, { now: NOW }),
      'code-evidence',
    );
    expect(r.status).toBe('not-evaluated');
  });

  it('flags in-progress and done items with no linked pull request when data exists', () => {
    const withPr = issue();
    const noPr = issue({ statusCategory: 'done' });
    const todo = issue({ statusCategory: 'new' });
    const graph = {
      read: true,
      hasAnyData: true,
      byKey: { [withPr.key]: { pullRequests: 2, deployments: 1 }, [noPr.key]: { pullRequests: 0, deployments: 0 } },
    };
    const r = byId(runChecks([withPr, noPr, todo], graph, { now: NOW }), 'code-evidence');
    expect(r.items.map((i) => i.key)).toEqual([noPr.key]);
    expect(r.note).toBeUndefined();
  });

  it('does not flag items that were not looked up in the graph, and says so', () => {
    const withPr = issue();
    const unread = issue();
    const graph = { read: true, hasAnyData: true, byKey: { [withPr.key]: { pullRequests: 1, deployments: 0 } } };
    const r = byId(runChecks([withPr, unread], graph, { now: NOW }), 'code-evidence');
    expect(r.status).toBe('pass');
    expect(r.note).toBe('1 work item could not be checked in Teamwork Graph.');
  });

  it('returns checks in a stable order', () => {
    const ids = runChecks([issue()], NO_GRAPH, { now: NOW }).map((r) => r.id);
    expect(ids).toEqual(['blocked', 'overdue', 'urgent-bugs', 'unowned', 'stalled', 'load', 'thin-definition', 'code-evidence']);
  });
});
