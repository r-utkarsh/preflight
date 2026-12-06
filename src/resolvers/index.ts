/**
 * UI resolvers for the project page and the issue panel.
 * The project and work item always come from the Forge context, never from the frontend payload,
 * so a crafted invoke() cannot point Preflight at a different project or item.
 */
import Resolver from '@forge/resolver';
import { parseScope } from '../jira/jql';
import { checkItem, InputError, listScopes, runScope, userMessage } from '../service';

const resolver = new Resolver();

type Ctx = { cloudId?: string; accountId?: string; extension?: { project?: { key?: string }; issue?: { key?: string } } };

const fail = (e: unknown) => {
  if (!(e instanceof InputError)) console.error(JSON.stringify({ preflight: 'resolver-error', message: e instanceof Error ? e.message : String(e) }));
  return { ok: false as const, error: userMessage(e) };
};

resolver.define('getScopes', async ({ context }) => {
  try {
    const ctx = context as Ctx;
    return { ok: true as const, ...(await listScopes(ctx.extension?.project?.key)) };
  } catch (e) {
    return fail(e);
  }
});

resolver.define('runScope', async ({ payload, context }) => {
  try {
    const ctx = context as Ctx;
    const scope = parseScope((payload as { scopeId?: unknown })?.scopeId);
    if (!scope) throw new InputError('Choose a scope to check.');
    const run = await runScope(ctx.extension?.project?.key, scope, ctx.cloudId, { record: true, accountId: ctx.accountId });
    console.log(JSON.stringify({ preflight: 'run-scope', scope: run.scope.id, verdict: run.report.verdict, total: run.report.totals.total, graph: run.report.sources.teamworkGraph }));
    return { ok: true as const, ...run };
  } catch (e) {
    return fail(e);
  }
});

resolver.define('checkItem', async ({ context }) => {
  try {
    const ctx = context as Ctx;
    const result = await checkItem(ctx.extension?.issue?.key, ctx.cloudId);
    if (!result) return { ok: false as const, error: 'This work item was not found, or you cannot see it.' };
    return { ok: true as const, ...result };
  } catch (e) {
    return fail(e);
  }
});

export const handler = resolver.getDefinitions();
