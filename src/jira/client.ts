/**
 * Jira REST calls. All requests run as the current user, so results respect the viewer's permissions.
 */
import { route } from '@forge/api';
import { asUser } from '../platform';
import type { IssueSnapshot } from '../engine/types';
import { ISSUE_FIELDS, toSnapshot } from './map';
import { isValidIssueKey, isValidProjectKey } from './jql';

/** Hard cap on work items read for one scope. Anything beyond is reported as truncated. */
export const SCOPE_ISSUE_CAP = 300;
const PAGE = 100;

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function json<T>(res: { ok: boolean; status: number; json(): Promise<unknown> }, what: string): Promise<T> {
  if (!res.ok) throw new JiraError(`${what} failed (${res.status})`, res.status);
  return (await res.json()) as T;
}

export async function searchIssues(jql: string, cap = SCOPE_ISSUE_CAP): Promise<{ issues: IssueSnapshot[]; truncated: boolean }> {
  const issues: IssueSnapshot[] = [];
  let nextPageToken: string | undefined;
  do {
    const res = await asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, fields: ISSUE_FIELDS, maxResults: Math.min(PAGE, cap - issues.length), ...(nextPageToken ? { nextPageToken } : {}) }),
    });
    const body = await json<{ issues?: unknown[]; nextPageToken?: string }>(res, 'Jira search');
    for (const raw of body.issues ?? []) issues.push(toSnapshot(raw));
    nextPageToken = typeof body.nextPageToken === 'string' ? body.nextPageToken : undefined;
  } while (nextPageToken && issues.length < cap);
  return { issues: issues.slice(0, cap), truncated: Boolean(nextPageToken) || issues.length > cap };
}

export async function countIssues(jql: string): Promise<number> {
  const res = await asUser().requestJira(route`/rest/api/3/search/approximate-count`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql: jql.replace(/ ORDER BY .*$/, '') }),
  });
  const body = await json<{ count?: number }>(res, 'Jira count');
  return typeof body.count === 'number' ? body.count : 0;
}

export interface ProjectInfo { key: string; name: string }

export async function getProject(projectKey: string): Promise<ProjectInfo> {
  if (!isValidProjectKey(projectKey)) throw new JiraError('Invalid project key', 400);
  const res = await asUser().requestJira(route`/rest/api/3/project/${projectKey}`, { headers: { Accept: 'application/json' } });
  const body = await json<{ key: string; name: string }>(res, 'Project lookup');
  return { key: body.key, name: body.name };
}

export interface VersionInfo { id: string; name: string; releaseDate: string | null; overdue: boolean }

export async function unreleasedVersions(projectKey: string): Promise<VersionInfo[]> {
  if (!isValidProjectKey(projectKey)) throw new JiraError('Invalid project key', 400);
  const res = await asUser().requestJira(route`/rest/api/3/project/${projectKey}/versions`, { headers: { Accept: 'application/json' } });
  const body = await json<Array<Record<string, unknown>>>(res, 'Version lookup');
  return body
    .filter((v) => v.released !== true && v.archived !== true && typeof v.id === 'string')
    .map((v) => ({
      id: v.id as string,
      name: typeof v.name === 'string' ? v.name : 'Version',
      releaseDate: typeof v.releaseDate === 'string' ? v.releaseDate : null,
      overdue: v.overdue === true,
    }))
    .slice(0, 20);
}

export async function getIssue(issueKey: string): Promise<{ snapshot: IssueSnapshot; projectKey: string } | null> {
  if (!isValidIssueKey(issueKey)) throw new JiraError('Invalid work item key', 400);
  const fields = [...ISSUE_FIELDS, 'project'].join(',');
  const res = await asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=${fields}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  const body = await json<{ fields?: { project?: { key?: string } } }>(res, 'Work item lookup');
  return { snapshot: toSnapshot(body), projectKey: body.fields?.project?.key ?? issueKey.split('-')[0]! };
}

export async function addComment(issueKey: string, body: unknown): Promise<{ id: string }> {
  if (!isValidIssueKey(issueKey)) throw new JiraError('Invalid work item key', 400);
  const res = await asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  const out = await json<{ id: string }>(res, 'Adding the comment');
  return { id: out.id };
}
