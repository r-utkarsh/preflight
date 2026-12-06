/**
 * Teamwork Graph (TWG) client.
 *
 * Facts this client is built around (Teamwork Graph API, Preview, Dec 2026):
 * - Calls must go through api.asUser().requestTeamworkGraph(); there is no asApp variant, and
 *   every row is permission-filtered for the viewer.
 * - Every operation needs a name shaped `<company>_<operation>` (operation >= 4 chars). Without it the
 *   API answers HTTP 200 with a DataFetchingException, so HTTP status alone proves nothing.
 * - Curated connections return at most 25 rows per page; page with `after`.
 * - A rate-limited call can return zero rows. We treat "errors present" as "not read", never as "empty".
 */
import { asUser } from '../platform';

const OP_PREFIX = 'preflight_';
export const PAGE_SIZE = 25;
const MAX_RETRIES = 2;
const TRANSIENT = /RATE_LIMIT|THROTTL|\b429\b|\b502\b|\b503\b|\b504\b|timed? ?out/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface TwgResult<T = Record<string, unknown>> {
  ok: boolean;
  data: T | null;
  error?: string;
}

export interface TwgOptions {
  /** Base delay for exponential backoff; tests pass 0. */
  baseDelayMs?: number;
}

/** One GraphQL call as the current user. Never throws for API failures. */
export async function twg(
  operation: string,
  query: string,
  variables: Record<string, unknown>,
  options: TwgOptions = {},
): Promise<TwgResult> {
  if (!/^[A-Za-z][A-Za-z0-9]{3,60}$/.test(operation)) throw new Error(`Invalid TWG operation name: ${operation}`);
  const operationName = `${OP_PREFIX}${operation}`;
  const text = query.replace(/^\s*query OP\b/, `query ${operationName}`);
  const base = options.baseDelayMs ?? 200;

  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let json: Record<string, unknown> | null = null;
    try {
      const res = await asUser().requestTeamworkGraph(text, variables, operationName);
      status = res.status;
      json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    } catch (e) {
      json = { errors: [{ message: e instanceof Error ? e.message : String(e) }] };
    }
    const errors = Array.isArray(json?.errors) ? (json.errors as Array<Record<string, unknown>>) : [];
    const first = errors[0];
    const ext = (first?.extensions ?? {}) as Record<string, unknown>;
    const error = first
      ? `${String(ext.classification ?? ext.errorType ?? 'error')}: ${String(first.message ?? '').slice(0, 160)}`
      : status >= 400
        ? `http-${status}`
        : null;
    const data = (json?.data ?? null) as Record<string, unknown> | null;
    if (!error && data) return { ok: true, data };
    if (attempt < MAX_RETRIES && TRANSIENT.test(`${error ?? ''} ${status}`)) {
      await sleep(base * 2 ** attempt + (base ? Math.floor(Math.random() * base) : 0));
      continue;
    }
    return { ok: false, data, error: error ?? 'no-data' };
  }
}

export interface TwgPage<N> {
  ok: boolean;
  nodes: N[];
  /** False when we stopped early (page cap) or a page failed. */
  complete: boolean;
  error?: string;
}

/** Reads a curated connection page by page. `field` is the root field in the query. */
export async function twgAll<N = Record<string, unknown>>(
  operation: string,
  query: string,
  variables: Record<string, unknown>,
  field: string,
  maxPages = 4,
  options: TwgOptions = {},
): Promise<TwgPage<N>> {
  const nodes: N[] = [];
  let after: string | null = null;
  for (let p = 0; p < maxPages; p++) {
    const r = await twg(operation, query, { ...variables, first: PAGE_SIZE, after }, options);
    if (!r.ok) return { ok: nodes.length > 0, nodes, complete: false, error: r.error };
    const conn = (r.data?.[field] ?? null) as { edges?: Array<{ node?: N | null }>; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } | null;
    if (!conn || !Array.isArray(conn.edges)) return { ok: false, nodes, complete: false, error: 'no-connection' };
    for (const e of conn.edges) if (e?.node) nodes.push(e.node);
    if (!conn.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) return { ok: true, nodes, complete: true };
    after = conn.pageInfo.endCursor;
  }
  return { ok: true, nodes, complete: false, error: 'page-cap' };
}

const CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC = /^\d{1,12}$/;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

export function workItemAri(cloudId: string, issueId: string): string {
  if (!CLOUD_ID.test(cloudId) || !NUMERIC.test(issueId)) throw new Error('Invalid ARI parts');
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}

export function userAri(accountId: string): string {
  if (!ACCOUNT_ID.test(accountId)) throw new Error('Invalid account id');
  return `ari:cloud:identity::user/${accountId}`;
}

/** Curated queries. `query OP` is replaced with the named operation by twg(). */
export const Q = {
  pullRequests: `query OP($id: ID!, $first: Int, $after: String) {
    jiraWorkItemLinkedExternalPullRequests(id: $id, first: $first, after: $after) {
      edges { node { ... on ExternalPullRequest { id displayName displayId url status lastUpdatedAt } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  deployments: `query OP($id: ID!, $first: Int, $after: String) {
    jiraWorkItemLinkedExternalDeployments(id: $id, first: $first, after: $after) {
      edges { node { ... on ExternalDeployment { id displayName url state lastUpdatedAt environment { displayName type } } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  goals: `query OP($id: ID!, $first: Int, $after: String) {
    jiraWorkItemGoals(id: $id, first: $first, after: $after) {
      edges { node { ... on AtlassianGoal { id name url } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  comments: `query OP($id: ID!, $since: String!, $first: Int, $after: String) {
    jiraWorkItemComments(id: $id, since: $since, first: $first, after: $after) {
      edges { node { ... on JiraWorkItemComment { createdAt author { name ... on AtlassianUser { accountId } } } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
  userTeams: `query OP($userId: ID!, $first: Int, $after: String) {
    atlassianUserInTeams(userId: $userId, first: $first, after: $after) {
      edges { node { ... on AtlassianTeam { id displayName } } }
      pageInfo { hasNextPage endCursor }
    }
  }`,
};
