/**
 * Project page: pick a scope, see the verdict, the evidence behind it, workload and trend.
 * Layout, top to bottom: question + scope picker, verdict, findings (high severity first), passed and
 * not-evaluated checks, workload, trend. Earlier results stay visible while a new check runs.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  DynamicTable,
  EmptyState,
  Heading,
  HorizontalBarChart,
  Inline,
  Label,
  LineChart,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  useProductContext,
  xcss,
} from '@forge/react';
import type { CheckResult, ReadinessReport, Severity } from '../engine/types';
import type { HistoryPoint } from '../store/history';
import type { ScopeOption } from '../service';
import { call, ErrorNotice, failing, IssueLink, Loading, SEVERITY, SourcesLine, VERDICT, type Result } from './shared';

type ScopesResult = Result<{ project: { key: string; name: string }; scopes: ScopeOption[] }>;
type RunResult = Result<{ scope: { id: string; label: string }; report: ReadinessReport; history: HistoryPoint[] }>;

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
/** Checks whose evidence is a share of work, not a list worth reading row by row. */
const AGGREGATE_CHECKS = new Set<CheckResult['id']>(['load']);

const panel = xcss({
  padding: 'space.300',
  borderRadius: 'radius.large',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  backgroundColor: 'elevation.surface.raised',
  boxShadow: 'elevation.shadow.raised',
});
const finding = xcss({
  padding: 'space.200',
  borderRadius: 'radius.medium',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
});
const findingHigh = xcss({
  padding: 'space.200',
  borderRadius: 'radius.medium',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border.danger',
  backgroundColor: 'color.background.danger.subtle',
});
const picker = xcss({ width: '300px' });
const sectionGap = xcss({ paddingBlockStart: 'space.200' });

function formatTime(iso: string, withTime = true) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return withTime ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function VerdictPanel({ report, scopeLabel, refreshing }: { report: ReadinessReport; scopeLabel: string; refreshing: boolean }) {
  const v = VERDICT[report.verdict];
  const fails = failing(report.checks);
  const high = fails.filter((c) => c.severity === 'high').length;
  return (
    <Box xcss={panel}>
      <Stack space="space.150">
        <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
          <Inline space="space.150" alignBlock="center">
            <Lozenge appearance={v.tone} isBold>
              {v.label}
            </Lozenge>
            <Heading size="large">
              {`${report.score}`}
            </Heading>
            <Text color="color.text.subtle">readiness score out of 100</Text>
          </Inline>
          <Inline space="space.075" alignBlock="center">
            {refreshing ? <Spinner size="small" label="Checking again" /> : null}
            <Text size="small" color="color.text.subtlest">
              {refreshing ? 'Checking again' : `Checked ${formatTime(report.generatedAt)}`}
            </Text>
          </Inline>
        </Inline>
        <Text>{v.message}</Text>
        <Text color="color.text.subtle">
          {report.sources.jira === 'truncated'
            ? report.totals.openInScope
              ? `${scopeLabel} has ${report.totals.openInScope.toLocaleString()} open work items. Preflight checked the first ${report.totals.total}, highest priority first.`
              : `Preflight checked the first ${report.totals.total} work items in ${scopeLabel}, highest priority first.`
            : `${scopeLabel} has ${plural(report.totals.open, 'open work item')} of ${report.totals.total}.`}{' '}
          {fails.length === 0
            ? 'Every check passed.'
            : `${plural(fails.length, 'check')} of ${report.checks.length} found problems${high ? `, ${high} of them high severity` : ''}.`}
        </Text>
        <SourcesLine sources={report.sources} />
      </Stack>
    </Box>
  );
}

function FindingCard({ check, siteUrl }: { check: CheckResult; siteUrl?: string }) {
  const sev = SEVERITY[check.severity];
  const aggregate = AGGREGATE_CHECKS.has(check.id);
  return (
    <Box xcss={check.severity === 'high' ? findingHigh : finding}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={sev.tone}>{sev.label}</Lozenge>
            <Heading size="medium">
              {check.title}
            </Heading>
          </Inline>
          <Text weight="semibold">{plural(check.items.length, 'work item')}</Text>
        </Inline>
        <Text size="small" color="color.text.subtle">
          {check.rule}
        </Text>
        {aggregate ? (
          <Text weight="medium">{check.note}</Text>
        ) : (
          <DynamicTable
            caption={`${check.title}: affected work items`}
            head={{
              cells: [
                { key: 'key', content: 'Work item' },
                { key: 'summary', content: 'Summary' },
                { key: 'why', content: 'Why it was flagged' },
              ],
            }}
            rows={check.items.map((i) => ({
              key: `${check.id}-${i.key}`,
              cells: [
                { key: 'key', content: <IssueLink siteUrl={siteUrl} issueKey={i.key} /> },
                { key: 'summary', content: i.summary || 'Untitled' },
                { key: 'why', content: i.detail },
              ],
            }))}
            rowsPerPage={5}
          />
        )}
      </Stack>
    </Box>
  );
}

function OtherChecks({ checks }: { checks: CheckResult[] }) {
  const passed = checks.filter((c) => c.status === 'pass');
  const skipped = checks.filter((c) => c.status === 'not-evaluated');
  if (!passed.length && !skipped.length) return null;
  return (
    <Stack space="space.150">
      {passed.length ? (
        <Inline space="space.075" shouldWrap alignBlock="center">
          <Text size="small" color="color.text.subtle">
            Passed:
          </Text>
          {passed.map((c) => (
            <Lozenge key={c.id} appearance="success">
              {c.title}
            </Lozenge>
          ))}
        </Inline>
      ) : null}
      {skipped.map((c) => (
        <SectionMessage key={c.id} appearance="information" title={`${c.title} was not checked`}>
          <Text>{c.note}</Text>
        </SectionMessage>
      ))}
    </Stack>
  );
}

function Workload({ report }: { report: ReadinessReport }) {
  const rows = report.workload.slice(0, 8);
  if (rows.length < 2) return null;
  const data = rows.map((w) => ({ person: w.name, open: w.open }));
  return (
    <Box xcss={sectionGap}>
      <Stack space="space.100">
        <Heading size="medium">Open work by person</Heading>
        {/* Charts take the category on xAccessor and the value on yAccessor, even when drawn horizontally. */}
        <HorizontalBarChart data={data} xAccessor="person" yAccessor="open" height={Math.max(160, data.length * 40)} hideMenu />
      </Stack>
    </Box>
  );
}

function Trend({ history }: { history: HistoryPoint[] }) {
  if (history.length < 2) {
    return (
      <Text size="small" color="color.text.subtlest">
        Check this scope again on another day to see how readiness is trending.
      </Text>
    );
  }
  // Numbered checks keep points evenly spaced and labels readable; the date range sits under the chart.
  const data = history.map((h, i) => ({ check: `#${i + 1}`, score: h.score }));
  const first = history[0];
  const last = history[history.length - 1];
  return (
    <Box xcss={sectionGap}>
      <Stack space="space.100">
        <Heading size="medium">Your readiness score over your last {history.length} checks</Heading>
        <LineChart data={data} xAccessor="check" yAccessor="score" height={200} hideMenu />
        {first && last ? (
          <Text size="small" color="color.text.subtlest">
            Check #1 on {formatTime(first.at)}, latest on {formatTime(last.at)}. Checks run within 10 minutes of each other count as one.
          </Text>
        ) : null}
      </Stack>
    </Box>
  );
}

function App() {
  const context = useProductContext();
  const siteUrl = context?.siteUrl;
  const [scopes, setScopes] = useState<ScopesResult | null>(null);
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [run, setRun] = useState<RunResult | null>(null);
  const [running, setRunning] = useState(false);

  const loadScopes = useCallback(() => {
    setScopes(null);
    call<ScopesResult>('getScopes')
      .then((r) => {
        setScopes(r);
        if (r.ok) setScopeId(r.scopes[0]?.id ?? 'open');
      })
      .catch(() => setScopes({ ok: false, error: 'Preflight could not load the sprints and versions in this space. Try again shortly.' }));
  }, []);

  const check = useCallback((id: string) => {
    setRunning(true);
    call<RunResult>('runScope', { scopeId: id })
      .then(setRun)
      .catch(() => setRun({ ok: false, error: 'Preflight could not reach Jira. Try again shortly.' }))
      .finally(() => setRunning(false));
  }, []);

  useEffect(loadScopes, [loadScopes]);
  useEffect(() => {
    if (scopeId) check(scopeId);
  }, [scopeId, check]);

  if (!scopes) return <Loading label="Finding sprints and versions" />;
  if (!scopes.ok) return <ErrorNotice message={scopes.error} onRetry={loadScopes} />;

  const options = scopes.scopes.map((s) => ({ label: `${s.label} · ${s.count.toLocaleString()} open`, value: s.id }));
  const selected = options.find((o) => o.value === scopeId) ?? null;
  const scopeLabel = scopes.scopes.find((s) => s.id === scopeId)?.label ?? 'This scope';
  const hint = scopes.scopes.find((s) => s.id === scopeId)?.hint;
  const shown = run && run.ok ? run : null;
  const fails = shown ? [...failing(shown.report.checks)].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.items.length - a.items.length) : [];

  return (
    <Stack space="space.300">
      <Inline space="space.300" alignBlock="end" spread="space-between" shouldWrap>
        <Stack space="space.050">
          <Heading size="xlarge">
            Are we ready to ship?
          </Heading>
          <Text color="color.text.subtle">
            Eight checks across Jira and Teamwork Graph for {scopes.project.name}. Every finding names its rule and the work items behind it.
          </Text>
        </Stack>
        <Box xcss={picker}>
          <Stack space="space.050">
            <Label labelFor="preflight-scope">Scope to check</Label>
            <Select
              inputId="preflight-scope"
              options={options}
              value={selected}
              isDisabled={running}
              onChange={(o: { value: string } | null) => o && setScopeId(o.value)}
            />
            {hint ? (
              <Text size="small" color="color.text.subtlest">
                {hint}
              </Text>
            ) : null}
          </Stack>
        </Box>
      </Inline>

      {!run && running ? <Loading label={`Checking ${scopeLabel}`} /> : null}
      {run && !run.ok && !running ? <ErrorNotice message={run.error} onRetry={() => scopeId && check(scopeId)} /> : null}
      {shown && shown.report.verdict === 'empty' ? (
        <EmptyState
          header={`Nothing to check in ${shown.scope.label}`}
          description="This scope has no work items yet. Add work to the sprint or version, or choose All open work."
        />
      ) : null}
      {shown && shown.report.verdict !== 'empty' ? (
        <Stack space="space.300">
          <VerdictPanel report={shown.report} scopeLabel={shown.scope.label} refreshing={running} />
          {fails.length ? (
            <Stack space="space.200">
              <Heading size="large">
                What needs attention
              </Heading>
              {fails.map((c) => (
                <FindingCard key={c.id} check={c} siteUrl={siteUrl} />
              ))}
            </Stack>
          ) : null}
          <OtherChecks checks={shown.report.checks} />
          <Workload report={shown.report} />
          <Trend history={shown.history} />
          <Text size="small" color="color.text.subtlest">
            Ask Preflight Copilot in Rovo Chat: “Are we ready to ship {shown.scope.label}?” It can post this brief as a comment for the team.
          </Text>
        </Stack>
      ) : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
