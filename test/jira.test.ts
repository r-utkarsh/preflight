import { describe, expect, it } from 'vitest';
import { jqlForScope, parseScope, isValidProjectKey, isValidIssueKey } from '../src/jira/jql';
import { adfTextLength, toSnapshot } from '../src/jira/map';

describe('parseScope', () => {
  it('accepts the three scope kinds', () => {
    expect(parseScope('open')).toEqual({ kind: 'open' });
    expect(parseScope('sprint')).toEqual({ kind: 'sprint' });
    expect(parseScope('version:10021')).toEqual({ kind: 'version', versionId: '10021' });
  });

  it('rejects anything else, including JQL injection attempts', () => {
    for (const bad of ['', 'version:', 'version:abc', 'version:1 OR 1=1', 'sprint:5', 'OPEN', 'version:12345678901234567890']) {
      expect(parseScope(bad), bad).toBeNull();
    }
  });
});

describe('jqlForScope', () => {
  it('builds quoted, ordered JQL', () => {
    expect(jqlForScope('SCRUM', { kind: 'open' })).toBe('project = "SCRUM" AND statusCategory != Done ORDER BY priority DESC, updated DESC');
    expect(jqlForScope('SCRUM', { kind: 'sprint' })).toBe('project = "SCRUM" AND sprint in openSprints() ORDER BY priority DESC, updated DESC');
    expect(jqlForScope('SCRUM', { kind: 'version', versionId: '10021' })).toBe('project = "SCRUM" AND fixVersion = 10021 ORDER BY priority DESC, updated DESC');
  });

  it('refuses invalid project keys', () => {
    expect(() => jqlForScope('scrum" OR project != "X', { kind: 'open' })).toThrow();
  });
});

describe('key validation', () => {
  it('validates project and issue keys', () => {
    expect(isValidProjectKey('SCRUM')).toBe(true);
    expect(isValidProjectKey('AB_2')).toBe(true);
    expect(isValidProjectKey('s')).toBe(false);
    expect(isValidProjectKey('X'.repeat(30))).toBe(false);
    expect(isValidIssueKey('SCRUM-12')).toBe(true);
    expect(isValidIssueKey('scrum-12')).toBe(false);
    expect(isValidIssueKey('SCRUM-12; DROP')).toBe(false);
  });
});

describe('adfTextLength', () => {
  it('counts text across nested ADF nodes and ignores whitespace-only text', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '  ' }] }] }] },
      ],
    };
    expect(adfTextLength(doc)).toBe(10);
    expect(adfTextLength(null)).toBe(0);
    expect(adfTextLength('plain string')).toBe(12);
  });

  it('stops walking pathological depth', () => {
    let node: Record<string, unknown> = { type: 'text', text: 'x' };
    for (let i = 0; i < 500; i++) node = { type: 'paragraph', content: [node] };
    expect(adfTextLength(node)).toBe(0);
  });
});

describe('toSnapshot', () => {
  it('maps the Jira fields the checks need', () => {
    const raw = {
      id: '10001',
      key: 'SCRUM-1',
      fields: {
        summary: 'Login fails',
        issuetype: { name: 'Bug' },
        status: { name: 'In Review', statusCategory: { key: 'indeterminate' } },
        priority: { name: 'High' },
        assignee: { accountId: 'abc', displayName: 'Ana' },
        duedate: '2026-12-10',
        updated: '2026-12-05T10:00:00.000+0000',
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Steps to reproduce' }] }] },
        issuelinks: [
          { type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'SCRUM-9', fields: { status: { statusCategory: { key: 'new' } } } } },
          { type: { name: 'Relates', inward: 'relates to', outward: 'relates to' }, outwardIssue: { key: 'SCRUM-3' } },
        ],
      },
    };
    const s = toSnapshot(raw);
    expect(s).toMatchObject({
      key: 'SCRUM-1',
      id: '10001',
      issueType: 'Bug',
      statusName: 'In Review',
      statusCategory: 'indeterminate',
      priority: 'High',
      assigneeId: 'abc',
      assigneeName: 'Ana',
      dueDate: '2026-12-10',
      descriptionLength: 18,
    });
    expect(new Date(s.updated).toISOString()).toBe('2026-12-05T10:00:00.000Z');
    expect(s.links).toEqual([
      { type: 'Blocks', direction: 'inward', relation: 'is blocked by', key: 'SCRUM-9', statusCategory: 'new' },
      { type: 'Relates', direction: 'outward', relation: 'relates to', key: 'SCRUM-3', statusCategory: 'unknown' },
    ]);
  });

  it('tolerates missing fields', () => {
    const s = toSnapshot({ id: '1', key: 'A-1', fields: {} });
    expect(s).toMatchObject({ summary: '', issueType: 'Unknown', statusCategory: 'unknown', priority: null, assigneeId: null, links: [] });
  });
});
