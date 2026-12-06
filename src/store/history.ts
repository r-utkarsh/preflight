/**
 * Run history in Forge KVS. Stores only counts and scores per project scope, never issue content,
 * so the trend chart works without keeping customer text outside Jira.
 */
import { kvs } from '@forge/kvs';
import type { ReadinessReport, Verdict } from '../engine/types';

export const HISTORY_LIMIT = 12;

export interface HistoryPoint {
  at: string;
  score: number;
  verdict: Verdict;
  open: number;
  failing: number;
}

const keyFor = (projectKey: string, scopeId: string) => `history:${projectKey}:${scopeId}`;

export function pointFrom(report: ReadinessReport): HistoryPoint {
  return {
    at: report.generatedAt,
    score: report.score,
    verdict: report.verdict,
    open: report.totals.open,
    failing: report.checks.filter((c) => c.status === 'fail').length,
  };
}

/** Appends a point and keeps the newest HISTORY_LIMIT. Returns the stored list, oldest first. */
export async function recordRun(projectKey: string, scopeId: string, point: HistoryPoint): Promise<HistoryPoint[]> {
  const key = keyFor(projectKey, scopeId);
  const existing = (await kvs.get<HistoryPoint[]>(key)) ?? [];
  const list = [...(Array.isArray(existing) ? existing : []), point].slice(-HISTORY_LIMIT);
  await kvs.set(key, list);
  return list;
}

export async function readHistory(projectKey: string, scopeId: string): Promise<HistoryPoint[]> {
  const list = await kvs.get<HistoryPoint[]>(keyFor(projectKey, scopeId));
  return Array.isArray(list) ? list : [];
}
