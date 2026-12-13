/**
 * Turns check results into a score (0-100) and a Go / Caution / Hold verdict.
 *
 * Penalty per failing item: high 12, medium 6, low 2.
 * Each check's penalty is capped (high 36, medium 18, low 8) so one noisy check cannot sink the score alone.
 * Hold: score < 60, or 3+ items are blocked or urgent bugs.
 * Caution: score < 85, or any high-severity check fails.
 */
import { runChecks } from './checks';
import type {
  CheckResult,
  CodeEvidenceIndex,
  EngineOptions,
  IssueSnapshot,
  ReadinessReport,
  Severity,
  Verdict,
  WorkloadRow,
} from './types';

const WEIGHT: Record<Severity, number> = { high: 12, medium: 6, low: 2 };
const CAP: Record<Severity, number> = { high: 36, medium: 18, low: 8 };
const HOLD_SCORE = 60;
const GO_SCORE = 85;
const HOLD_CRITICAL_ITEMS = 3;

export function scoreChecks(checks: CheckResult[]): { score: number; verdict: Exclude<Verdict, 'empty'> } {
  const failing = checks.filter((c) => c.status === 'fail');
  const penalty = failing.reduce((sum, c) => sum + Math.min(c.items.length * WEIGHT[c.severity], CAP[c.severity]), 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const critical = failing
    .filter((c) => c.id === 'blocked' || c.id === 'urgent-bugs')
    .reduce((n, c) => n + c.items.length, 0);
  const anyHigh = failing.some((c) => c.severity === 'high');
  let verdict: Exclude<Verdict, 'empty'> = 'go';
  if (score < HOLD_SCORE || critical >= HOLD_CRITICAL_ITEMS) verdict = 'hold';
  else if (score < GO_SCORE || anyHigh) verdict = 'caution';
  return { score, verdict };
}

export function workloadOf(issues: IssueSnapshot[]): WorkloadRow[] {
  const rows = new Map<string, WorkloadRow>();
  for (const i of issues) {
    if (i.statusCategory === 'done') continue;
    const id = i.assigneeId ?? '__none__';
    const row = rows.get(id) ?? { assigneeId: i.assigneeId, name: i.assigneeName ?? 'Unassigned', open: 0 };
    row.open += 1;
    rows.set(id, row);
  }
  return [...rows.values()].sort((a, b) => {
    if (a.assigneeId === null) return 1;
    if (b.assigneeId === null) return -1;
    return b.open - a.open || a.name.localeCompare(b.name);
  });
}

export function buildReport(
  issues: IssueSnapshot[],
  graph: CodeEvidenceIndex,
  options: EngineOptions,
  meta: { truncated: boolean; graph: ReadinessReport['sources']['teamworkGraph']; openInScope?: number | null },
): ReadinessReport {
  const done = issues.filter((i) => i.statusCategory === 'done').length;
  const checks = runChecks(issues, graph, options);
  const totals: ReadinessReport['totals'] = { total: issues.length, open: issues.length - done, done };
  if (meta.truncated && typeof meta.openInScope === 'number') totals.openInScope = meta.openInScope;
  const base = {
    totals,
    checks,
    workload: workloadOf(issues),
    sources: { jira: meta.truncated ? ('truncated' as const) : ('complete' as const), teamworkGraph: meta.graph },
    generatedAt: options.now.toISOString(),
  };
  if (issues.length === 0) return { verdict: 'empty', score: 100, ...base };
  return { ...scoreChecks(checks), ...base };
}
