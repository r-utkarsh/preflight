/**
 * Maps raw Jira REST issue JSON to the engine's IssueSnapshot.
 * Every field access is defensive: Jira omits fields the viewer cannot see.
 */
import type { IssueLink, IssueSnapshot, StatusCategory } from '../engine/types';

/** The Jira fields requested by every search. Keep in sync with toSnapshot. */
export const ISSUE_FIELDS = [
  'summary',
  'issuetype',
  'status',
  'priority',
  'assignee',
  'duedate',
  'updated',
  'description',
  'issuelinks',
] as const;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

const MAX_ADF_DEPTH = 64;

class TooDeep extends Error {}

function walkAdf(node: unknown, depth: number): number {
  if (depth > MAX_ADF_DEPTH) throw new TooDeep();
  if (!node || typeof node !== 'object') return 0;
  const n = node as Json;
  let total = n.type === 'text' && typeof n.text === 'string' ? n.text.trim().length : 0;
  if (Array.isArray(n.content)) for (const child of n.content) total += walkAdf(child, depth + 1);
  return total;
}

/**
 * Counts visible characters in an Atlassian Document Format node (or a plain string).
 * A tree deeper than MAX_ADF_DEPTH is treated as empty rather than walked.
 */
export function adfTextLength(node: unknown): number {
  if (typeof node === 'string') return node.trim().length;
  try {
    return walkAdf(node, 0);
  } catch (e) {
    if (e instanceof TooDeep) return 0;
    throw e;
  }
}

function category(status: unknown): StatusCategory {
  const key = str(obj(obj(status).statusCategory).key);
  return key === 'new' || key === 'indeterminate' || key === 'done' ? key : 'unknown';
}

function mapLink(raw: unknown): IssueLink | null {
  const l = obj(raw);
  const type = obj(l.type);
  const inward = obj(l.inwardIssue);
  const outward = obj(l.outwardIssue);
  const other = Object.keys(inward).length ? inward : outward;
  const key = str(other.key);
  if (!key) return null;
  const direction = Object.keys(inward).length ? 'inward' : 'outward';
  return {
    type: str(type.name) ?? 'Link',
    direction,
    relation: str(direction === 'inward' ? type.inward : type.outward) ?? '',
    key,
    statusCategory: category(obj(other.fields).status),
  };
}

export function toSnapshot(raw: unknown): IssueSnapshot {
  const r = obj(raw);
  const f = obj(r.fields);
  const assignee = obj(f.assignee);
  const updatedRaw = str(f.updated);
  const updated = updatedRaw && !Number.isNaN(Date.parse(updatedRaw)) ? new Date(updatedRaw).toISOString() : new Date(0).toISOString();
  const due = str(f.duedate);
  return {
    key: str(r.key) ?? '',
    id: str(r.id) ?? '',
    summary: str(f.summary) ?? '',
    issueType: str(obj(f.issuetype).name) ?? 'Unknown',
    statusName: str(obj(f.status).name) ?? 'Unknown',
    statusCategory: category(f.status),
    priority: str(obj(f.priority).name),
    assigneeId: str(assignee.accountId),
    assigneeName: str(assignee.displayName),
    dueDate: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
    updated,
    descriptionLength: adfTextLength(f.description),
    links: Array.isArray(f.issuelinks) ? f.issuelinks.map(mapLink).filter((l): l is IssueLink => l !== null) : [],
  };
}
