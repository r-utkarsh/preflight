/**
 * Readiness brief: a short summary posted as a Jira comment (ADF) and returned as plain text to Rovo.
 */
import type { ReadinessReport, Verdict } from './types';

export const VERDICT_LABEL: Record<Verdict, string> = {
  go: 'Go',
  caution: 'Caution',
  hold: 'Hold',
  empty: 'Nothing to check',
};

const MAX_KEYS_PER_CHECK = 5;
const MAX_CHECKS = 4;

export interface BriefInput {
  scopeLabel: string;
  projectKey: string;
  report: ReadinessReport;
}

function lines({ scopeLabel, projectKey, report }: BriefInput) {
  const headline = `Preflight: ${VERDICT_LABEL[report.verdict]} (${report.score}/100) for ${projectKey} · ${scopeLabel}`;
  const { openInScope } = report.totals;
  const totals =
    report.sources.jira === 'truncated'
      ? openInScope
        ? `Checked the first ${report.totals.total} of ${openInScope.toLocaleString('en-US')} open work items.`
        : `Checked the first ${report.totals.total} work items in this scope.`
      : `${report.totals.open} open of ${report.totals.total} work items.`;
  const failing = report.checks.filter((c) => c.status === 'fail').slice(0, MAX_CHECKS);
  const bullets = failing.map((c) => {
    const keys = c.items.slice(0, MAX_KEYS_PER_CHECK).map((i) => i.key);
    const more = c.items.length > keys.length ? ` and ${c.items.length - keys.length} more` : '';
    return { title: c.title, text: `${c.items.length}: ${keys.join(', ')}${more}` };
  });
  return { headline, totals, bullets };
}

export function briefText(input: BriefInput): string {
  const { headline, totals, bullets } = lines(input);
  const body = bullets.length ? bullets.map((b) => `- ${b.title} ${b.text}`).join('\n') : '- All checks passed.';
  return `${headline}\n${totals}\n${body}`;
}

/** Atlassian Document Format for a Jira comment. Only text nodes, so no markup from issue data is interpreted. */
export function briefAdf(input: BriefInput): Record<string, unknown> {
  const { headline, totals, bullets } = lines(input);
  const text = (t: string, marks?: Array<{ type: string }>) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
  const items = bullets.length
    ? bullets.map((b) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [text(`${b.title} `, [{ type: 'strong' }]), text(b.text)] }] }))
    : [{ type: 'listItem', content: [{ type: 'paragraph', content: [text('All checks passed.')] }] }];
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'paragraph', content: [text(headline, [{ type: 'strong' }])] },
      { type: 'paragraph', content: [text(totals)] },
      { type: 'bulletList', content: items },
      { type: 'paragraph', content: [text(`Checked ${input.report.generatedAt.slice(0, 16).replace('T', ' ')} UTC by Preflight.`, [{ type: 'em' }])] },
    ],
  };
}
