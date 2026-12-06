import type { IssueSnapshot, CodeEvidenceIndex } from '../src/engine/types';

export const NOW = new Date('2026-12-07T10:00:00Z');

let seq = 0;
/** Builds a healthy, in-progress work item; override only what a test cares about. */
export function issue(over: Partial<IssueSnapshot> = {}): IssueSnapshot {
  seq += 1;
  return {
    key: `SCRUM-${seq}`,
    id: String(10000 + seq),
    summary: `Work item ${seq}`,
    issueType: 'Story',
    statusName: 'In Progress',
    statusCategory: 'indeterminate',
    priority: 'Medium',
    assigneeId: `acc-${seq % 7}`,
    assigneeName: `Person ${seq % 7}`,
    dueDate: null,
    updated: '2026-12-06T09:00:00Z',
    descriptionLength: 240,
    links: [],
    ...over,
  };
}

export const NO_GRAPH: CodeEvidenceIndex = { read: false, hasAnyData: false, byKey: {} };
