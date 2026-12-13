/**
 * Run history in Forge KVS. Stores only counts and scores, never issue content.
 *
 * History is kept per viewer. Each point is computed from one person's permission-filtered view of
 * Jira, so sharing points between people would let someone with narrower access compare counts and
 * learn how many issues are hidden from them (for example by issue security levels).
 */
import { kvs } from '@forge/kvs';
import type { ReadinessReport, Verdict } from '../engine/types';

export const HISTORY_LIMIT = 12;
/** Re-running the same scope within this window replaces the last point instead of adding one. */
export const SAME_RUN_WINDOW_MS = 10 * 60_000;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

export interface HistoryPoint {
  at: string;
  score: number;
  verdict: Verdict;
  open: number;
  failing: number;
}

const keyFor = (projectKey: string, scopeId: string, accountId: string) => `history:${projectKey}:${scopeId}:${accountId}`;
const validViewer = (accountId: string | undefined): accountId is string => typeof accountId === 'string' && ACCOUNT_ID.test(accountId) && !/\s/.test(accountId);

export function pointFrom(report: ReadinessReport): HistoryPoint {
  return {
    at: report.generatedAt,
    score: report.score,
    verdict: report.verdict,
    open: report.totals.open,
    failing: report.checks.filter((c) => c.status === 'fail').length,
  };
}

/**
 * Appends a point to this viewer's history and keeps the newest HISTORY_LIMIT.
 * Returns the viewer's list, oldest first. Without a valid viewer id nothing is stored.
 */
export async function recordRun(projectKey: string, scopeId: string, accountId: string | undefined, point: HistoryPoint): Promise<HistoryPoint[]> {
  if (!validViewer(accountId)) return [];
  const key = keyFor(projectKey, scopeId, accountId);
  const existing = await kvs.get<HistoryPoint[]>(key);
  const previous = Array.isArray(existing) ? existing : [];
  const last = previous[previous.length - 1];
  const gap = last ? Date.parse(point.at) - Date.parse(last.at) : NaN;
  const kept = Number.isFinite(gap) && gap >= 0 && gap < SAME_RUN_WINDOW_MS ? previous.slice(0, -1) : previous;
  const list = [...kept, point].slice(-HISTORY_LIMIT);
  await kvs.set(key, list);
  return list;
}

export async function readHistory(projectKey: string, scopeId: string, accountId: string | undefined): Promise<HistoryPoint[]> {
  if (!validViewer(accountId)) return [];
  const list = await kvs.get<HistoryPoint[]>(keyFor(projectKey, scopeId, accountId));
  return Array.isArray(list) ? list : [];
}
