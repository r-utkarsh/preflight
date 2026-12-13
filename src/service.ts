/**
 * Service layer shared by the UI resolvers and the Rovo actions.
 * Inputs are validated here so both entry points get the same protection.
 */
import { runChecks } from './engine/checks';
import { buildReport } from './engine/score';
import { briefAdf, briefText } from './engine/brief';
import type { CheckResult, IssueSnapshot, ReadinessReport } from './engine/types';
import { isValidIssueKey, isValidProjectKey, jqlForScope, parseScope, scopeId, withStatusCategory, type Scope } from './jira/jql';
import { addComment, countIssues, getIssue, getProject, JiraError, SCOPE_ISSUE_CAP, searchIssues, unreleasedVersions } from './jira/client';
import { itemGraphContext, scopeCodeEvidence, type ItemGraphContext } from './twg/context';
import { pointFrom, readHistory, recordRun, type HistoryPoint } from './store/history';

export class InputError extends Error {}

export interface ScopeOption {
  id: string;
  label: string;
  hint: string;
  count: number;
}

export function requireProjectKey(value: unknown): string {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!key) throw new InputError('Which Jira space should I check? Give me its key, for example SCRUM.');
  if (!isValidProjectKey(key)) throw new InputError('That is not a valid Jira space (project) key, for example SCRUM.');
  return key;
}

export function requireIssueKey(value: unknown): string {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!key) throw new InputError('Which work item? Give me its key, for example SCRUM-12.');
  if (!isValidIssueKey(key)) throw new InputError('That is not a valid work item key, for example SCRUM-12.');
  return key;
}

async function safeCount(jql: string): Promise<number | null> {
  try {
    return await countIssues(jql);
  } catch {
    return null;
  }
}

/** Counts the open (not Done) work in a scope, so every scope is measured the same way. */
function openCount(projectKey: string, scope: Scope): Promise<number | null> {
  const base = jqlForScope(projectKey, scope).replace(/ ORDER BY .*$/, '');
  return safeCount(scope.kind === 'open' ? base : `${base} AND statusCategory != Done`);
}

/** Scopes a lead can check in a project: open sprints, each unreleased version, all open work. Counts are open work only. */
export async function listScopes(projectKeyInput: unknown): Promise<{ project: { key: string; name: string }; scopes: ScopeOption[] }> {
  const projectKey = requireProjectKey(projectKeyInput);
  const [project, versions] = await Promise.all([getProject(projectKey), unreleasedVersions(projectKey).catch(() => [])]);
  const scopes: ScopeOption[] = [];

  const sprintCount = await openCount(projectKey, { kind: 'sprint' });
  if (sprintCount && sprintCount > 0) scopes.push({ id: 'sprint', label: 'Open sprints', hint: 'Everything in active and future sprints', count: sprintCount });

  const versionCounts = await Promise.all(versions.map((v) => openCount(projectKey, { kind: 'version', versionId: v.id })));
  versions.forEach((v, i) => {
    const count = versionCounts[i] ?? 0;
    if (count === null || count === 0) return;
    const when = v.releaseDate ? `release ${v.releaseDate}${v.overdue ? ', overdue' : ''}` : 'no release date';
    scopes.push({ id: `version:${v.id}`, label: v.name, hint: `Fix version, ${when}`, count });
  });

  const allOpen = (await openCount(projectKey, { kind: 'open' })) ?? 0;
  scopes.push({ id: 'open', label: 'All open work', hint: 'Every unresolved work item in the space', count: allOpen });
  return { project, scopes };
}

/** Resolves a Rovo-provided scope: an id ("open", "sprint", "version:10001") or a version name ("v2.1"). */
export async function resolveScope(projectKey: string, input: unknown): Promise<Scope> {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return { kind: 'sprint' };
  const lower = raw.toLowerCase();
  if (lower === 'open' || lower === 'all' || lower === 'all open work') return { kind: 'open' };
  if (lower === 'sprint' || lower === 'open sprints' || lower === 'current sprint' || lower === 'active sprint') return { kind: 'sprint' };
  const parsed = parseScope(raw);
  if (parsed) return parsed;
  if (raw.length > 100) throw new InputError('That release name is too long.');
  const versions = await unreleasedVersions(projectKey);
  const match = versions.find((v) => v.name.toLowerCase() === lower || v.id === raw);
  if (!match) {
    const names = versions.map((v) => v.name).slice(0, 8);
    throw new InputError(
      names.length
        ? `No unreleased version called "${raw.slice(0, 60)}". Unreleased versions: ${names.join(', ')}.`
        : `No unreleased version called "${raw.slice(0, 60)}", and this space has no unreleased versions.`,
    );
  }
  return { kind: 'version', versionId: match.id };
}

async function scopeLabel(projectKey: string, scope: Scope): Promise<string> {
  if (scope.kind === 'open') return 'All open work';
  if (scope.kind === 'sprint') return 'Open sprints';
  const versions = await unreleasedVersions(projectKey).catch(() => []);
  return versions.find((v) => v.id === scope.versionId)?.name ?? `Version ${scope.versionId}`;
}

export interface ScopeRun {
  project: { key: string };
  scope: { id: string; label: string };
  report: ReadinessReport;
  history: HistoryPoint[];
}

/**
 * Reads a scope's work items, open work first. A large scope is checked on its open work only (up to the
 * cap) and reports the real open total; a scope that fits gets its done work added after the open work.
 */
async function readScope(projectKey: string, scope: Scope): Promise<{ issues: IssueSnapshot[]; truncated: boolean; openInScope: number | null }> {
  const jql = jqlForScope(projectKey, scope);
  const openJql = scope.kind === 'open' ? jql : withStatusCategory(jql, 'open');
  const open = await searchIssues(openJql);
  if (open.truncated) return { ...open, openInScope: await countIssues(openJql).catch(() => null) };
  const room = SCOPE_ISSUE_CAP - open.issues.length;
  if (scope.kind === 'open' || room <= 0) return { ...open, openInScope: null };
  const done = await searchIssues(withStatusCategory(jql, 'done'), room);
  return { issues: [...open.issues, ...done.issues], truncated: done.truncated, openInScope: null };
}

export async function runScope(
  projectKeyInput: unknown,
  scope: Scope,
  cloudId: string | undefined,
  options: { record: boolean; now?: Date; accountId?: string },
): Promise<ScopeRun> {
  const projectKey = requireProjectKey(projectKeyInput);
  const [{ issues, truncated, openInScope }, label] = await Promise.all([readScope(projectKey, scope), scopeLabel(projectKey, scope)]);
  const graph = await scopeCodeEvidence(cloudId, issues);
  const report = buildReport(issues, graph.index, { now: options.now ?? new Date() }, { truncated, graph: graph.status, openInScope });
  const id = scopeId(scope);
  const history = options.record
    ? await recordRun(projectKey, id, options.accountId, pointFrom(report)).catch(() => [])
    : await readHistory(projectKey, id, options.accountId).catch(() => []);
  return { project: { key: projectKey }, scope: { id, label }, report, history };
}

export type ItemState = 'clear' | 'attention' | 'at-risk';

export interface ItemCheck {
  item: { key: string; summary: string; status: string; type: string; assignee: string | null; priority: string | null };
  state: ItemState;
  findings: Array<Pick<CheckResult, 'id' | 'title' | 'severity'> & { detail: string }>;
  graph: ItemGraphContext;
}

/** Readiness of one work item plus its Teamwork Graph context. */
export async function checkItem(issueKeyInput: unknown, cloudId: string | undefined, now = new Date()): Promise<ItemCheck | null> {
  const issueKey = requireIssueKey(issueKeyInput);
  const found = await getIssue(issueKey);
  if (!found) return null;
  const { snapshot } = found;
  const graph = await itemGraphContext(cloudId, snapshot);
  const graphRead = graph.status === 'read' || graph.status === 'partial';
  const prCount = graph.pullRequests.length;
  const checks = runChecks([snapshot], { read: graphRead, hasAnyData: prCount > 0 || graph.deployments.length > 0, byKey: { [snapshot.key]: { pullRequests: prCount, deployments: graph.deployments.length } } }, { now });
  const findings = checks
    .filter((c) => c.status === 'fail' && c.id !== 'load')
    .map((c) => ({ id: c.id, title: c.title, severity: c.severity, detail: c.items[0]?.detail ?? c.rule }));
  const state: ItemState = findings.some((f) => f.severity === 'high') ? 'at-risk' : findings.length > 0 ? 'attention' : 'clear';
  return {
    item: {
      key: snapshot.key,
      summary: snapshot.summary,
      status: snapshot.statusName,
      type: snapshot.issueType,
      assignee: snapshot.assigneeName,
      priority: snapshot.priority,
    },
    state,
    findings,
    graph,
  };
}

/**
 * Posts a readiness brief as a comment on a work item. The only write Preflight makes.
 *
 * The brief always describes the target work item's own space. Posting one space's keys, version name
 * and counts on a work item in another space would show them to that space's audience, so a scope
 * project that differs from the target's project is refused rather than silently used.
 */
export async function postBrief(
  scopeProjectInput: unknown,
  scopeInput: unknown,
  issueKeyInput: unknown,
  cloudId: string | undefined,
): Promise<{ issueKey: string; commentId: string; text: string }> {
  const issueKey = requireIssueKey(issueKeyInput);
  const target = await getIssue(issueKey);
  if (!target) throw new InputError(`${issueKey} was not found, or you cannot see it.`);
  const targetProject = requireProjectKey(target.projectKey);
  const requested = typeof scopeProjectInput === 'string' && scopeProjectInput.trim() ? requireProjectKey(scopeProjectInput) : targetProject;
  if (requested !== targetProject) {
    throw new InputError(`A readiness brief can only be posted on a work item in the same space. ${issueKey} is in ${targetProject}, not ${requested}.`);
  }
  const scope = await resolveBriefScope(targetProject, scopeInput);
  const run = await runScope(targetProject, scope, cloudId, { record: false });
  const input = { scopeLabel: run.scope.label, projectKey: run.project.key, report: run.report };
  const { id } = await addComment(issueKey, briefAdf(input));
  return { issueKey, commentId: id, text: briefText(input) };
}

/** An empty scope means the open sprints, falling back to all open work when the space has none. */
export async function resolveBriefScope(projectKey: string, input: unknown): Promise<Scope> {
  const scope = await resolveScope(projectKey, input);
  if (scope.kind === 'sprint' && !(typeof input === 'string' && input.trim())) {
    const count = await countIssues(jqlForScope(projectKey, scope)).catch(() => 0);
    if (count === 0) return { kind: 'open' };
  }
  return scope;
}

/** Converts thrown errors into a message that is safe to show to users and agents. */
export function userMessage(e: unknown): string {
  if (e instanceof InputError) return e.message;
  if (e instanceof JiraError) {
    if (e.status === 401 || e.status === 403) return 'You do not have permission to see that in Jira.';
    if (e.status === 404) return 'That Jira space or work item was not found, or you cannot see it.';
    if (e.status === 400) return 'Jira could not run that check. The space may not support sprints or versions.';
    if (e.status === 429) return 'Jira is rate limiting requests. Try again in a minute.';
    return 'Jira did not respond as expected. Try again shortly.';
  }
  return 'Something went wrong while running Preflight. Try again shortly.';
}
