/**
 * Project page: pick a scope, see the verdict, the evidence behind it, workload and trend.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  DynamicTable,
  EmptyState,
  Heading,
  HorizontalBarChart,
  Inline,
  LineChart,
  Lozenge,
  SectionMessage,
  Select,
  Stack,
  Text,
  useProductContext,
  xcss,
} from '@forge/react';
import type { CheckResult, ReadinessReport } from '../engine/types';
import type { HistoryPoint } from '../store/history';
import type { ScopeOption } from '../service';
import { call, ErrorNotice, failing, IssueLink, Loading, SEVERITY, SourcesLine, VERDICT, type Result } from './shared';

type ScopesResult = Result<{ project: { key: string; name: string }; scopes: ScopeOption[] }>;
type RunResult = Result<{ scope: { id: string; label: string }; report: ReadinessReport; history: HistoryPoint[] }>;

const verdictBox = xcss({
  padding: 'space.300',
  borderRadius: 'radius.large',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
  backgroundColor: 'elevation.surface.raised',
});
const section = xcss({ paddingBlockStart: 'space.300' });
const card = xcss({
  padding: 'space.200',
  borderRadius: 'radius.medium',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderColor: 'color.border',
});

function formatTime(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function VerdictPanel({ report, scopeLabel }: { report: ReadinessReport; scopeLabel: string }) {
  const v = VERDICT[report.verdict];
  const fails = failing(report.checks);
  const high = fails.filter((c) => c.severity === 'high').length;
  return (
    <Box xcss={verdictBox}>
      <Stack space="space.150">
        <Inline space="space.200" alignBlock="center" spread="space-between" shouldWrap>
          <Inline space="space.150" alignBlock="center">
            <Lozenge appearance={v.tone} isBold>
              {v.label}
            </Lozenge>
            <Heading size="large" as="h2">
              {report.verdict === 'empty' ? scopeLabel : `${report.score} / 100`}
            </Heading>
          </Inline>
          <Text color="color.text.subtle">Checked {formatTime(report.generatedAt)}</Text>
        </Inline>
        <Text>{v.message}</Text>
        {report.verdict !== 'empty' ? (
          <Text color="color.text.subtle">
            {scopeLabel}: {report.totals.open} open of {report.totals.total} work items · {fails.length} of {report.checks.length} checks need attention
            {high ? ` · ${high} high severity` : ''}
          </Text>
        ) : null}
        <SourcesLine sources={report.sources} />
      </Stack>
    </Box>
  );
}

function FindingCard({ check, siteUrl }: { check: CheckResult; siteUrl?: string }) {
  const sev = SEVERITY[check.severity];
  return (
    <Box xcss={card}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Inline space="space.100" alignBlock="center">
            <Heading size="small" as="h4">
              {check.title}
            </Heading>
            <Lozenge appearance={sev.tone}>{sev.label}</Lozenge>
          </Inline>
          <Text weight="semibold">{check.items.length}</Text>
        </Inline>
        <Text size="small" color="color.text.subtle">
          {check.note ?? check.rule}
        </Text>
        <DynamicTable
          caption={`${check.title}: affected work items`}
          head={{
            cells: [
              { key: 'key', content: 'Work item', width: 15 },
              { key: 'summary', content: 'Summary', width: 50 },
              { key: 'why', content: 'Why', width: 35 },
            ],
          }}
          rows={check.items.map((i) => ({
            key: `${check.id}-${i.key}`,
            cells: [
              { key: 'key', content: <IssueLink siteUrl={siteUrl} issueKey={i.key} /> },
              { key: 'summary', content: i.summary },
              { key: 'why', content: i.detail },
            ],
          }))}
          rowsPerPage={5}
        />
      </Stack>
    </Box>
  );
}

function ChecksSummary({ checks }: { checks: CheckResult[] }) {
  const passed = checks.filter((c) => c.status === 'pass');
  const skipped = checks.filter((c) => c.status === 'not-evaluated');
  return (
    <Stack space="space.100">
      {passed.length ? (
        <Inline space="space.075" shouldWrap alignBlock="center">
          <Text size="small" color="color.text.subtle">
            Passed
          </Text>
          {passed.map((c) => (
            <Lozenge key={c.id} appearance="success">
              {c.title}
            </Lozenge>
          ))}
        </Inline>
      ) : null}
      {skipped.map((c) => (
        <SectionMessage key={c.id} appearance="information" title={`${c.title} was not evaluated`}>
          <Text>{c.note}</Text>
        </SectionMessage>
      ))}
    </Stack>
  );
}

function Workload({ report }: { report: ReadinessReport }) {
  if (report.workload.length === 0) return null;
  const data = report.workload.slice(0, 8).map((w) => ({ person: w.name, open: w.open }));
  return (
    <Box xcss={section}>
      <Stack space="space.100">
        <Heading size="small" as="h3">
          Open work by person
        </Heading>
        <HorizontalBarChart data={data} xAccessor="open" yAccessor="person" height={Math.max(140, data.length * 36)} hideMenu />
      </Stack>
    </Box>
  );
}

function Trend({ history }: { history: HistoryPoint[] }) {
  if (history.length < 2) {
    return (
      <Text size="small" color="color.text.subtlest">
        Run this scope again later to see the readiness trend.
      </Text>
    );
  }
  const data = history.map((h, i) => ({ run: `#${i + 1}`, score: h.score }));
  return (
    <Box xcss={section}>
      <Stack space="space.100">
        <Heading size="small" as="h3">
          Readiness trend
        </Heading>
        <LineChart data={data} xAccessor="run" yAccessor="score" height={180} hideMenu />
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
      .catch(() => setScopes({ ok: false, error: 'Preflight could not load scopes for this space.' }));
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

  const options = scopes.scopes.map((s) => ({ label: `${s.label} (${s.count})`, value: s.id }));
  const selected = options.find((o) => o.value === scopeId) ?? null;
  const scopeLabel = scopes.scopes.find((s) => s.id === scopeId)?.label ?? 'Scope';

  return (
    <Stack space="space.300">
      <Inline space="space.200" alignBlock="end" spread="space-between" shouldWrap>
        <Stack space="space.050">
          <Heading size="medium" as="h1">
            Are we ready to ship?
          </Heading>
          <Text color="color.text.subtle">Eight explainable checks across Jira and Teamwork Graph for {scopes.project.name}.</Text>
        </Stack>
        <Box xcss={xcss({ width: '280px' })}>
          <Select
            inputId="preflight-scope"
            aria-label="Scope to check"
            options={options}
            value={selected}
            isDisabled={running}
            onChange={(o: { value: string } | null) => o && setScopeId(o.value)}
          />
        </Box>
      </Inline>

      {running || !run ? <Loading label={`Checking ${scopeLabel}`} /> : null}
      {!running && run && !run.ok ? <ErrorNotice message={run.error} onRetry={() => scopeId && check(scopeId)} /> : null}
      {!running && run && run.ok ? (
        run.report.verdict === 'empty' ? (
          <EmptyState
            header="Nothing to check in this scope"
            description="Add work items to this sprint or version, or choose All open work."
          />
        ) : (
          <Stack space="space.300">
            <VerdictPanel report={run.report} scopeLabel={run.scope.label} />
            <Stack space="space.200">
              {failing(run.report.checks).map((c) => (
                <FindingCard key={c.id} check={c} siteUrl={siteUrl} />
              ))}
              <ChecksSummary checks={run.report.checks} />
            </Stack>
            <Workload report={run.report} />
            <Trend history={run.history} />
            <Text size="small" color="color.text.subtlest">
              Ask Preflight Copilot in Rovo Chat: "Are we ready to ship {run.scope.label}?"
            </Text>
          </Stack>
        )
      ) : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
