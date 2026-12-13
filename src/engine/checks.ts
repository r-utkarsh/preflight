/**
 * The eight readiness checks. Each one is a plain function of the scope's work items,
 * so every finding can be explained by the rule text and the listed items.
 */
import type {
  CheckId,
  CheckResult,
  CodeEvidenceIndex,
  EngineOptions,
  FindingItem,
  IssueSnapshot,
  Severity,
} from './types';
import { humanDuration } from './humanize';

const DAY_MS = 86_400_000;
const URGENT_PRIORITIES = new Set(['highest', 'high', 'blocker', 'critical']);
const DEFINED_TYPES = new Set(['story', 'task']);
const THIN_DESCRIPTION_CHARS = 30;
const LOAD_SHARE = 0.4;
const LOAD_MIN_OPEN = 5;
const DEFAULT_STALLED_DAYS = 5;

const isOpen = (i: IssueSnapshot) => i.statusCategory !== 'done';
const isUnresolved = (category: IssueSnapshot['statusCategory']) => category !== 'done';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const daysBetween = (from: Date, to: Date) => Math.floor((to.getTime() - from.getTime()) / DAY_MS);

function result(
  id: CheckId,
  title: string,
  rule: string,
  severity: Severity,
  items: FindingItem[],
  note?: string,
): CheckResult {
  return { id, title, rule, severity, status: items.length > 0 ? 'fail' : 'pass', items, ...(note ? { note } : {}) };
}

const item = (i: IssueSnapshot, detail: string): FindingItem => ({ key: i.key, summary: i.summary, detail });

function blocked(issues: IssueSnapshot[]): CheckResult {
  const items: FindingItem[] = [];
  for (const i of issues.filter(isOpen)) {
    const blockers = i.links.filter(
      (l) => l.direction === 'inward' && /block/i.test(l.relation) && isUnresolved(l.statusCategory),
    );
    if (blockers.length === 0) continue;
    const described = blockers.map((b) => (b.statusCategory === 'unknown' ? `${b.key} (status not visible)` : b.key));
    items.push(item(i, `blocked by ${described.join(', ')}`));
  }
  return result('blocked', 'Blocked work', 'Open work with an unresolved "is blocked by" link', 'high', items);
}

function overdue(issues: IssueSnapshot[], now: Date): CheckResult {
  const today = now.toISOString().slice(0, 10);
  const items = issues
    .filter((i) => isOpen(i) && i.dueDate !== null && i.dueDate < today)
    .map((i) => item(i, `due ${i.dueDate}, ${humanDuration(daysBetween(new Date(`${i.dueDate}T00:00:00Z`), new Date(`${today}T00:00:00Z`)))} late`));
  return result('overdue', 'Overdue', 'Open work whose due date has passed', 'high', items);
}

function urgentBugs(issues: IssueSnapshot[]): CheckResult {
  const items = issues
    .filter((i) => isOpen(i) && i.issueType.toLowerCase() === 'bug' && URGENT_PRIORITIES.has((i.priority ?? '').toLowerCase()))
    .map((i) => item(i, `${i.priority} priority bug, ${i.statusName}`));
  return result('urgent-bugs', 'Urgent bugs open', 'Open bugs with Highest or High priority', 'high', items);
}

function unowned(issues: IssueSnapshot[]): CheckResult {
  const items = issues.filter((i) => isOpen(i) && !i.assigneeId).map((i) => item(i, `no assignee, ${i.statusName}`));
  return result('unowned', 'Unowned work', 'Open work with no assignee', 'medium', items);
}

function stalled(issues: IssueSnapshot[], now: Date, days: number): CheckResult {
  const items = issues
    .filter((i) => i.statusCategory === 'indeterminate')
    .map((i) => ({ i, idle: daysBetween(new Date(i.updated), now) }))
    .filter(({ idle }) => idle >= days)
    .map(({ i, idle }) => item(i, `${i.statusName}, no update for ${humanDuration(idle)}`));
  return result('stalled', 'Stalled work', `In-progress work not updated for ${days}+ days`, 'medium', items);
}

function load(issues: IssueSnapshot[]): CheckResult {
  const open = issues.filter((i) => isOpen(i) && i.assigneeId);
  const rule = `One person holds more than ${LOAD_SHARE * 100}% of assigned open work (checked when ${LOAD_MIN_OPEN}+ items are open)`;
  if (open.length < LOAD_MIN_OPEN) return result('load', 'Load concentration', rule, 'medium', []);
  const counts = new Map<string, IssueSnapshot[]>();
  for (const i of open) counts.set(i.assigneeId as string, [...(counts.get(i.assigneeId as string) ?? []), i]);
  const [top] = [...counts.values()].sort((a, b) => b.length - a.length);
  if (!top || top.length / open.length <= LOAD_SHARE) return result('load', 'Load concentration', rule, 'medium', []);
  const name = top[0]?.assigneeName ?? 'One person';
  const share = Math.round((top.length / open.length) * 100);
  return result(
    'load',
    'Load concentration',
    rule,
    'medium',
    top.map((i) => item(i, `assigned to ${name}`)),
    `${name} holds ${top.length} of ${open.length} assigned open items (${share}%)`,
  );
}

function thinDefinition(issues: IssueSnapshot[]): CheckResult {
  const items = issues
    .filter((i) => isOpen(i) && DEFINED_TYPES.has(i.issueType.toLowerCase()) && i.descriptionLength < THIN_DESCRIPTION_CHARS)
    .map((i) => item(i, i.descriptionLength === 0 ? 'no description' : `description is ${i.descriptionLength} characters`));
  return result('thin-definition', 'Thin definition', `Open stories and tasks with under ${THIN_DESCRIPTION_CHARS} characters of description`, 'low', items);
}

function codeEvidence(issues: IssueSnapshot[], graph: CodeEvidenceIndex): CheckResult {
  const base = {
    id: 'code-evidence' as const,
    title: 'Code evidence',
    rule: 'In-progress or done work with no linked pull request in Teamwork Graph',
    severity: 'low' as const,
  };
  if (!graph.read && !issues.some((i) => i.statusCategory !== 'new')) {
    return { ...base, status: 'not-evaluated', items: [], note: 'None of the checked work is in progress or done yet, so there was no code to look for.' };
  }
  if (!graph.read) {
    return { ...base, status: 'not-evaluated', items: [], note: 'Teamwork Graph could not be read for this scope, so code evidence was not checked.' };
  }
  if (!graph.hasAnyData) {
    return { ...base, status: 'not-evaluated', items: [], note: 'No pull requests or deployments are linked to this scope in Teamwork Graph yet. Connect a source code tool to enable this check.' };
  }
  const items = issues
    .filter((i) => i.statusCategory !== 'new' && graph.byKey[i.key]?.pullRequests === 0)
    .map((i) => item(i, `${i.statusName}, no linked pull request`));
  const unread = issues.filter((i) => i.statusCategory !== 'new' && !graph.byKey[i.key]).length;
  const note = unread > 0 ? `${plural(unread, 'work item')} could not be checked in Teamwork Graph.` : undefined;
  return result(base.id, base.title, base.rule, base.severity, items, note);
}

/** Runs every check in a fixed order. */
export function runChecks(issues: IssueSnapshot[], graph: CodeEvidenceIndex, options: EngineOptions): CheckResult[] {
  const days = options.stalledDays ?? DEFAULT_STALLED_DAYS;
  return [
    blocked(issues),
    overdue(issues, options.now),
    urgentBugs(issues),
    unowned(issues),
    stalled(issues, options.now, days),
    load(issues),
    thinDefinition(issues),
    codeEvidence(issues, graph),
  ];
}
