/**
 * TEMPORARY development diagnostic, removed before release.
 * Runs the real service and Rovo action handlers as the demo-site owner, so the Jira, Teamwork Graph and
 * KVS paths can be verified end to end against seeded data from the CLI.
 */
import { runAs } from './platform';
import { checkItem, listScopes, runScope } from './service';
import { checkScopeAction, checkWorkItemAction, listScopesAction, postBriefAction } from './actions';

const OWNER = '712020:f2b6b10c-242a-4e9c-8fbd-5faf1ae45121';

type Req = { queryParameters?: Record<string, string[]> };
type Ctx = { installContext?: string };

export async function diagnose(request: Req, context: Ctx) {
  const cloudId = (context.installContext ?? '').split('/').pop();
  const step = request.queryParameters?.step?.[0] ?? 'read';
  const t0 = Date.now();
  const timed = async <T>(fn: () => Promise<T>) => {
    const s = Date.now();
    const value = await fn();
    return { ms: Date.now() - s, value };
  };
  const out = await runAs(OWNER, async () => {
    if (step === 'post') {
      return { postBrief: await timed(() => postBriefAction({ targetIssueKey: 'MOBL-47', scope: 'Version 1.0', context: { cloudId } })) };
    }
    return {
      listScopes: await timed(() => listScopes('MOBL')),
      runScopeSprint: await timed(() => runScope('MOBL', { kind: 'sprint' }, cloudId, { record: true })),
      checkItem: await timed(() => checkItem('MOBL-47', cloudId)),
      actionListScopes: await timed(() => listScopesAction({ projectKey: 'mobl' })),
      actionCheckScope: await timed(() => checkScopeAction({ projectKey: 'MOBL', scope: 'Version 1.0', context: { cloudId } })),
      actionCheckScopeDefault: await timed(() => checkScopeAction({ context: { cloudId, jira: { projectKey: 'PLAT' } } })),
      actionCheckWorkItem: await timed(() => checkWorkItemAction({ context: { cloudId, jira: { issueKey: 'MOBL-51' } } })),
      actionBadInput: await timed(() => checkScopeAction({ projectKey: 'MOBL', scope: 'v9" OR project != X', context: { cloudId } })),
    };
  });
  return { statusCode: 200, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify({ totalMs: Date.now() - t0, ...out }, null, 1) };
}
