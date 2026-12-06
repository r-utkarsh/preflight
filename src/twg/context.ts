/**
 * Builds Teamwork Graph context from curated queries:
 * - per scope: pull request evidence for in-progress and done work (feeds the code-evidence check)
 * - per work item: pull requests, deployments, goals, recent commenters, assignee's teams
 */
import type { CodeEvidenceIndex, IssueSnapshot } from '../engine/types';
import { Q, twgAll, userAri, workItemAri, type TwgOptions } from './client';

/** Max work items whose code evidence we look up per scope run, to stay well inside action time limits. */
export const EVIDENCE_ITEM_CAP = 30;
const CONCURRENCY = 4;

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  });
  await Promise.all(workers);
  return out;
}

export type GraphStatus = 'read' | 'partial' | 'unavailable' | 'skipped';

export async function scopeCodeEvidence(
  cloudId: string | undefined,
  issues: IssueSnapshot[],
  options: TwgOptions = {},
): Promise<{ index: CodeEvidenceIndex; status: GraphStatus }> {
  const candidates = issues.filter((i) => i.statusCategory !== 'new').slice(0, EVIDENCE_ITEM_CAP);
  if (!cloudId || candidates.length === 0) {
    return { index: { read: false, hasAnyData: false, byKey: {} }, status: 'skipped' };
  }
  const results = await mapLimit(candidates, CONCURRENCY, async (i) => {
    let ari: string;
    try {
      ari = workItemAri(cloudId, i.id);
    } catch {
      return { key: i.key, ok: false, count: 0 };
    }
    const r = await twgAll('linkedPulls', Q.pullRequests, { id: ari }, 'jiraWorkItemLinkedExternalPullRequests', 1, options);
    return { key: i.key, ok: r.ok, count: r.nodes.length };
  });
  const read = results.filter((r) => r.ok);
  const byKey: CodeEvidenceIndex['byKey'] = {};
  for (const r of read) byKey[r.key] = { pullRequests: r.count, deployments: 0 };
  const eligible = issues.filter((i) => i.statusCategory !== 'new').length;
  const status: GraphStatus = read.length === 0 ? 'unavailable' : read.length < eligible ? 'partial' : 'read';
  return { index: { read: read.length > 0, hasAnyData: read.some((r) => r.count > 0), byKey }, status };
}

export interface LinkedPullRequest { title: string; id: string | null; status: string | null; url: string | null }
export interface LinkedDeployment { name: string; state: string | null; environment: string | null; url: string | null }
export interface LinkedGoal { name: string; url: string | null }
export interface Commenter { name: string; comments: number; lastAt: string | null }

export interface ItemGraphContext {
  status: GraphStatus;
  pullRequests: LinkedPullRequest[];
  deployments: LinkedDeployment[];
  goals: LinkedGoal[];
  commenters: Commenter[];
  assigneeTeams: string[];
  /** Plain-language notes about anything that could not be read. */
  notes: string[];
}

type Node = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
/** Only https URLs are passed to the UI as links; other schemes such as javascript: and data: are dropped. */
const safeUrl = (v: unknown): string | null => {
  const u = s(v);
  return u && /^https:\/\//i.test(u) ? u : null;
};

export async function itemGraphContext(
  cloudId: string | undefined,
  issue: IssueSnapshot,
  options: TwgOptions = {},
): Promise<ItemGraphContext> {
  const empty: ItemGraphContext = { status: 'skipped', pullRequests: [], deployments: [], goals: [], commenters: [], assigneeTeams: [], notes: [] };
  if (!cloudId) return { ...empty, notes: ['Site id was not available, so Teamwork Graph was not queried.'] };
  let ari: string;
  try {
    ari = workItemAri(cloudId, issue.id);
  } catch {
    return { ...empty, notes: ['This work item id could not be used with Teamwork Graph.'] };
  }

  const teamsQuery = issue.assigneeId
    ? twgAll<Node>('assigneeTeams', Q.userTeams, { userId: userAri(issue.assigneeId) }, 'atlassianUserInTeams', 1, options)
    : Promise.resolve({ ok: true, nodes: [] as Node[], complete: true });

  const [prs, deps, goals, comments, teams] = await Promise.all([
    twgAll<Node>('linkedPulls', Q.pullRequests, { id: ari }, 'jiraWorkItemLinkedExternalPullRequests', 2, options),
    twgAll<Node>('linkedDeploys', Q.deployments, { id: ari }, 'jiraWorkItemLinkedExternalDeployments', 2, options),
    twgAll<Node>('workItemGoals', Q.goals, { id: ari }, 'jiraWorkItemGoals', 1, options),
    twgAll<Node>('workItemComments', Q.comments, { id: ari, since: 'P30D' }, 'jiraWorkItemComments', 2, options),
    teamsQuery,
  ]);

  const notes: string[] = [];
  const label: Array<[string, { ok: boolean; complete: boolean }]> = [
    ['pull requests', prs],
    ['deployments', deps],
    ['goals', goals],
    ['recent comments', comments],
    ['assignee teams', teams],
  ];
  for (const [name, r] of label) {
    if (!r.ok) notes.push(`${name[0]!.toUpperCase()}${name.slice(1)} could not be read.`);
    else if (!r.complete) notes.push(`Only the first page of ${name} is shown.`);
  }

  const byAuthor = new Map<string, Commenter>();
  for (const c of comments.nodes) {
    const name = s((c.author as Node | undefined)?.name) ?? 'Someone';
    const row = byAuthor.get(name) ?? { name, comments: 0, lastAt: null };
    row.comments += 1;
    const at = s(c.createdAt);
    if (at && (!row.lastAt || at > row.lastAt)) row.lastAt = at;
    byAuthor.set(name, row);
  }

  const results = [prs, deps, goals, comments, teams];
  const okCount = results.filter((r) => r.ok).length;
  return {
    status: okCount === 0 ? 'unavailable' : okCount < results.length ? 'partial' : 'read',
    pullRequests: prs.nodes.map((n) => ({ title: s(n.displayName) ?? 'Pull request', id: s(n.displayId), status: s(n.status), url: safeUrl(n.url) })),
    deployments: deps.nodes.map((n) => ({
      name: s(n.displayName) ?? 'Deployment',
      state: s(n.state),
      environment: s((n.environment as Node | undefined)?.displayName) ?? s((n.environment as Node | undefined)?.type),
      url: safeUrl(n.url),
    })),
    goals: goals.nodes.map((n) => ({ name: s(n.name) ?? 'Goal', url: safeUrl(n.url) })),
    commenters: [...byAuthor.values()].sort((a, b) => b.comments - a.comments).slice(0, 6),
    assigneeTeams: teams.nodes.map((n) => s(n.displayName)).filter((n): n is string => n !== null).slice(0, 5),
    notes,
  };
}
