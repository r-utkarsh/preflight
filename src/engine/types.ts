/**
 * Core data types for the readiness engine.
 * The engine is pure: it never imports Forge packages, so it can be unit tested directly.
 */

export type StatusCategory = 'new' | 'indeterminate' | 'done' | 'unknown';

/** A link from this work item to another one, as Jira reports it. */
export interface IssueLink {
  /** Link type name, e.g. "Blocks". */
  type: string;
  /** "inward" means the other item points at this one (e.g. "is blocked by"). */
  direction: 'inward' | 'outward';
  /** Text of the relation from this item's point of view, e.g. "is blocked by". */
  relation: string;
  key: string;
  /** Status category of the linked item; 'unknown' when the viewer cannot see it. */
  statusCategory: StatusCategory;
}

/** The fields of one work item that the checks need. Built by src/jira/map.ts. */
export interface IssueSnapshot {
  key: string;
  id: string;
  summary: string;
  issueType: string;
  statusName: string;
  statusCategory: StatusCategory;
  priority: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  /** ISO date (YYYY-MM-DD) or null. */
  dueDate: string | null;
  /** ISO timestamp of the last update. */
  updated: string;
  /** Number of visible characters in the description. */
  descriptionLength: number;
  links: IssueLink[];
}

/** Development evidence from Teamwork Graph for one work item. */
export interface CodeEvidence {
  pullRequests: number;
  deployments: number;
}

/**
 * Code evidence for a scope, keyed by issue key.
 * `read` is false when the graph could not be read; checks must then report "not evaluated".
 */
export interface CodeEvidenceIndex {
  read: boolean;
  /** True when the site has any development data at all for this scope. */
  hasAnyData: boolean;
  byKey: Record<string, CodeEvidence>;
}

export type Severity = 'high' | 'medium' | 'low';

export type CheckId =
  | 'blocked'
  | 'overdue'
  | 'urgent-bugs'
  | 'unowned'
  | 'stalled'
  | 'load'
  | 'thin-definition'
  | 'code-evidence';

export type CheckStatus = 'pass' | 'fail' | 'not-evaluated';

export interface FindingItem {
  key: string;
  summary: string;
  /** Short reason specific to this item, e.g. "blocked by SCRUM-9 (In Progress)". */
  detail: string;
}

export interface CheckResult {
  id: CheckId;
  title: string;
  /** Plain description of the rule and its threshold. */
  rule: string;
  severity: Severity;
  status: CheckStatus;
  items: FindingItem[];
  /** Explains a not-evaluated or aggregate result. */
  note?: string;
}

export type Verdict = 'go' | 'caution' | 'hold' | 'empty';

export interface WorkloadRow {
  assigneeId: string | null;
  name: string;
  open: number;
}

export interface ReadinessReport {
  verdict: Verdict;
  score: number;
  /** openInScope is set only when the scope was larger than the read cap: the real open count from Jira. */
  totals: { total: number; open: number; done: number; openInScope?: number };
  checks: CheckResult[];
  workload: WorkloadRow[];
  /** Data sources and whether they were read fully. */
  sources: { jira: 'complete' | 'truncated'; teamworkGraph: 'read' | 'partial' | 'unavailable' | 'skipped' };
  generatedAt: string;
}

export interface EngineOptions {
  /** "Now" for deterministic tests. */
  now: Date;
  /** Days without update before in-progress work counts as stalled. */
  stalledDays?: number;
}
