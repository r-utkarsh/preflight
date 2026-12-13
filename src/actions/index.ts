/**
 * Rovo action handlers. Rovo fills `inputs` from the conversation, so they are untrusted:
 * every value is validated, and Jira context from `payload.context` is used as the fallback.
 * Responses are compact JSON for the agent to phrase.
 */
import type { CheckResult, ReadinessReport } from '../engine/types';
import { VERDICT_LABEL } from '../engine/brief';
import { checkItem, InputError, listScopes, postBrief, requireProjectKey, resolveBriefScope, runScope, userMessage } from '../service';

interface ActionPayload {
  [input: string]: unknown;
  context?: { cloudId?: string; accountId?: string; jira?: { projectKey?: string; issueKey?: string } };
}

const MAX_ITEMS_PER_CHECK = 8;

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const projectFrom = (p: ActionPayload) => str(p.projectKey) ?? p.context?.jira?.projectKey;
const issueFrom = (p: ActionPayload, input = 'issueKey') => str(p[input]) ?? p.context?.jira?.issueKey;

function failure(e: unknown) {
  if (!(e instanceof InputError)) console.error(JSON.stringify({ preflight: 'action-error', message: e instanceof Error ? e.message : String(e) }));
  return { error: userMessage(e) };
}

function compactCheck(c: CheckResult) {
  return {
    check: c.title,
    severity: c.severity,
    status: c.status,
    rule: c.rule,
    ...(c.note ? { note: c.note } : {}),
    items: c.items.slice(0, MAX_ITEMS_PER_CHECK).map((i) => ({ key: i.key, summary: i.summary.slice(0, 120), detail: i.detail })),
    ...(c.items.length > MAX_ITEMS_PER_CHECK ? { moreItems: c.items.length - MAX_ITEMS_PER_CHECK } : {}),
  };
}

function compactReport(r: ReadinessReport) {
  return {
    verdict: VERDICT_LABEL[r.verdict],
    score: r.score,
    totals: r.totals,
    failingChecks: r.checks.filter((c) => c.status === 'fail').map(compactCheck),
    passedChecks: r.checks.filter((c) => c.status === 'pass').map((c) => c.title),
    notEvaluated: r.checks.filter((c) => c.status === 'not-evaluated').map((c) => ({ check: c.title, note: c.note })),
    workload: r.workload.slice(0, 8),
    sources: r.sources,
  };
}

/** An empty scope input means the current sprint, falling back to all open work when there are no sprints. */
const scopeFor = resolveBriefScope;

export async function listScopesAction(payload: ActionPayload) {
  try {
    const { project, scopes } = await listScopes(projectFrom(payload));
    return { project, scopes: scopes.map((s) => ({ scope: s.id, name: s.label, openWorkItems: s.count, hint: s.hint })) };
  } catch (e) {
    return failure(e);
  }
}

export async function checkScopeAction(payload: ActionPayload) {
  try {
    const projectKey = requireProjectKey(projectFrom(payload));
    const scope = await scopeFor(projectKey, payload.scope);
    const run = await runScope(projectKey, scope, payload.context?.cloudId, { record: false });
    console.log(JSON.stringify({ preflight: 'action-check-scope', scope: run.scope.id, verdict: run.report.verdict }));
    return { project: projectKey, scope: run.scope, ...compactReport(run.report) };
  } catch (e) {
    return failure(e);
  }
}

export async function checkWorkItemAction(payload: ActionPayload) {
  try {
    const result = await checkItem(issueFrom(payload), payload.context?.cloudId);
    if (!result) return { error: 'That work item was not found, or you cannot see it.' };
    return result;
  } catch (e) {
    return failure(e);
  }
}

export async function postBriefAction(payload: ActionPayload) {
  try {
    // The brief always describes the target work item's own space; postBrief refuses a different space.
    const out = await postBrief(payload.projectKey, payload.scope, issueFrom(payload, 'targetIssueKey'), payload.context?.cloudId);
    console.log(JSON.stringify({ preflight: 'action-post-brief', issue: out.issueKey }));
    return { posted: true, issueKey: out.issueKey, brief: out.text };
  } catch (e) {
    return failure(e);
  }
}
