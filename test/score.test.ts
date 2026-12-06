import { describe, expect, it } from 'vitest';
import { buildReport, scoreChecks, workloadOf } from '../src/engine/score';
import type { CheckResult } from '../src/engine/types';
import { issue, NOW, NO_GRAPH } from './fixtures';

const fail = (id: CheckResult['id'], severity: CheckResult['severity'], n: number): CheckResult => ({
  id,
  title: id,
  rule: '',
  severity,
  status: 'fail',
  items: Array.from({ length: n }, (_, i) => ({ key: `K-${i}`, summary: '', detail: '' })),
});

describe('scoreChecks', () => {
  it('scores 100 and Go with no failures', () => {
    expect(scoreChecks([])).toEqual({ score: 100, verdict: 'go' });
  });

  it('applies per-item weights with per-check caps', () => {
    // high: 12 each capped at 36; medium: 6 capped at 18; low: 2 capped at 8
    expect(scoreChecks([fail('overdue', 'high', 1)]).score).toBe(88);
    expect(scoreChecks([fail('overdue', 'high', 10)]).score).toBe(64);
    expect(scoreChecks([fail('unowned', 'medium', 10)]).score).toBe(82);
    expect(scoreChecks([fail('thin-definition', 'low', 10)]).score).toBe(92);
  });

  it('never drops below 0', () => {
    const many = [
      fail('blocked', 'high', 9),
      fail('overdue', 'high', 9),
      fail('urgent-bugs', 'high', 9),
      fail('unowned', 'medium', 9),
    ];
    expect(scoreChecks(many).score).toBe(0);
  });

  it('is Caution when any high-severity check fails even with a good score', () => {
    expect(scoreChecks([fail('overdue', 'high', 1)]).verdict).toBe('caution');
  });

  it('is Caution below 85 without high failures', () => {
    expect(scoreChecks([fail('unowned', 'medium', 3), fail('stalled', 'medium', 1)]).verdict).toBe('caution');
    expect(scoreChecks([fail('thin-definition', 'low', 2)]).verdict).toBe('go');
  });

  it('is Hold below 60', () => {
    const r = scoreChecks([fail('blocked', 'high', 3), fail('overdue', 'high', 1)]);
    expect(r.score).toBe(52);
    expect(r.verdict).toBe('hold');
  });

  it('is Hold with 3+ blocked or urgent items regardless of score', () => {
    expect(scoreChecks([fail('urgent-bugs', 'high', 3)]).verdict).toBe('hold');
  });

  it('ignores checks that passed or were not evaluated', () => {
    const ne: CheckResult = { ...fail('code-evidence', 'low', 4), status: 'not-evaluated' };
    expect(scoreChecks([ne]).score).toBe(100);
  });
});

describe('workloadOf', () => {
  it('counts open items per person, unassigned last, sorted by load', () => {
    const rows = workloadOf([
      issue({ assigneeId: 'a', assigneeName: 'Ana' }),
      issue({ assigneeId: 'b', assigneeName: 'Bo' }),
      issue({ assigneeId: 'b', assigneeName: 'Bo' }),
      issue({ assigneeId: null, assigneeName: null }),
      issue({ assigneeId: 'a', assigneeName: 'Ana', statusCategory: 'done' }),
    ]);
    expect(rows).toEqual([
      { assigneeId: 'b', name: 'Bo', open: 2 },
      { assigneeId: 'a', name: 'Ana', open: 1 },
      { assigneeId: null, name: 'Unassigned', open: 1 },
    ]);
  });
});

describe('buildReport', () => {
  it('returns an empty verdict when the scope has no work', () => {
    const r = buildReport([], NO_GRAPH, { now: NOW }, { truncated: false, graph: 'skipped' });
    expect(r.verdict).toBe('empty');
    expect(r.totals).toEqual({ total: 0, open: 0, done: 0 });
  });

  it('is Go when every item in scope is done', () => {
    const r = buildReport([issue({ statusCategory: 'done' })], NO_GRAPH, { now: NOW }, { truncated: false, graph: 'skipped' });
    expect(r.verdict).toBe('go');
    expect(r.totals).toEqual({ total: 1, open: 0, done: 1 });
  });

  it('records source completeness', () => {
    const r = buildReport([issue()], NO_GRAPH, { now: NOW }, { truncated: true, graph: 'unavailable' });
    expect(r.sources).toEqual({ jira: 'truncated', teamworkGraph: 'unavailable' });
    expect(r.generatedAt).toBe(NOW.toISOString());
  });
});
