/**
 * Scope parsing and JQL building.
 * Scope ids come from the UI and from Rovo inputs, so they are parsed strictly and never
 * concatenated into JQL without validation.
 */

export type Scope = { kind: 'open' } | { kind: 'sprint' } | { kind: 'version'; versionId: string };

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,19}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$/;
const VERSION_ID = /^\d{1,12}$/;

export const isValidProjectKey = (key: unknown): key is string => typeof key === 'string' && PROJECT_KEY.test(key);
export const isValidIssueKey = (key: unknown): key is string => typeof key === 'string' && ISSUE_KEY.test(key);

export function parseScope(id: unknown): Scope | null {
  if (id === 'open') return { kind: 'open' };
  if (id === 'sprint') return { kind: 'sprint' };
  if (typeof id === 'string' && id.startsWith('version:')) {
    const versionId = id.slice('version:'.length);
    if (VERSION_ID.test(versionId)) return { kind: 'version', versionId };
  }
  return null;
}

export const scopeId = (s: Scope): string => (s.kind === 'version' ? `version:${s.versionId}` : s.kind);

/** Narrows scope JQL to open (not Done) or done work, keeping any ORDER BY at the end. */
export function withStatusCategory(jql: string, which: 'open' | 'done'): string {
  const clause = which === 'open' ? 'statusCategory != Done' : 'statusCategory = Done';
  const at = jql.indexOf(' ORDER BY ');
  return at < 0 ? `${jql} AND ${clause}` : `${jql.slice(0, at)} AND ${clause}${jql.slice(at)}`;
}

const ORDER = ' ORDER BY priority DESC, updated DESC';

export function jqlForScope(projectKey: string, scope: Scope): string {
  if (!isValidProjectKey(projectKey)) throw new Error('Invalid project key');
  const project = `project = "${projectKey}"`;
  switch (scope.kind) {
    case 'open':
      return `${project} AND statusCategory != Done${ORDER}`;
    case 'sprint':
      return `${project} AND sprint in openSprints()${ORDER}`;
    case 'version':
      if (!VERSION_ID.test(scope.versionId)) throw new Error('Invalid version id');
      return `${project} AND fixVersion = ${scope.versionId}${ORDER}`;
  }
}
