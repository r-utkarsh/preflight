/**
 * Issue panel: readiness of one work item and its Teamwork Graph context.
 * Groups with data are shown; empty groups collapse into one line so the panel stays short.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, { Box, Heading, Inline, Link, Lozenge, SectionMessage, Stack, Text, xcss } from '@forge/react';
import type { ItemCheck } from '../service';
import { call, ErrorNotice, Loading, SEVERITY, type Result } from './shared';

type ItemResult = Result<ItemCheck>;
type Tone = 'success' | 'moved' | 'removed' | 'inprogress' | 'default';

const STATE: Record<ItemCheck['state'], { label: string; tone: Tone; text: string }> = {
  clear: { label: 'Ready', tone: 'success', text: 'No readiness problems on this work item.' },
  attention: { label: 'Needs attention', tone: 'moved', text: 'Worth fixing before the release.' },
  'at-risk': { label: 'At risk', tone: 'removed', text: 'This work item could hold up the release.' },
};

const PR_TONE: Record<string, Tone> = { MERGED: 'success', DECLINED: 'removed', OPEN: 'inprogress', DRAFT: 'default' };
const DEPLOY_TONE: Record<string, Tone> = { SUCCESSFUL: 'success', FAILED: 'removed', ROLLED_BACK: 'removed', CANCELLED: 'default', IN_PROGRESS: 'inprogress', PENDING: 'inprogress' };
const words = (s: string) => s.toLowerCase().replace(/_/g, ' ');

const divider = xcss({ paddingBlockStart: 'space.100' });

function Linked({ text, url }: { text: string; url: string | null }) {
  return url ? <Link href={url}>{text}</Link> : <Text>{text}</Text>;
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Stack space="space.075">
      <Heading size="xsmall" as="h4">
        {title}
      </Heading>
      {children}
    </Stack>
  );
}

function GraphContext({ graph }: { graph: ItemCheck['graph'] }) {
  const empty: string[] = [];
  if (!graph.pullRequests.length) empty.push('pull requests');
  if (!graph.deployments.length) empty.push('deployments');
  if (!graph.goals.length) empty.push('goals');
  if (!graph.commenters.length) empty.push('recent comments');
  const unavailable = graph.status === 'unavailable' || graph.status === 'skipped';

  return (
    <Box xcss={divider}>
      <Stack space="space.150">
        <Inline space="space.100" alignBlock="center">
          <Heading size="xsmall" as="h3">
            From Teamwork Graph
          </Heading>
          {unavailable ? <Lozenge appearance="default">not available</Lozenge> : null}
        </Inline>

        {graph.pullRequests.length ? (
          <Group title="Pull requests">
            {graph.pullRequests.map((p, i) => (
              <Inline key={`pr-${i}`} space="space.100" alignBlock="center">
                {p.status ? <Lozenge appearance={PR_TONE[p.status] ?? 'default'}>{words(p.status)}</Lozenge> : null}
                <Linked text={p.id ? `#${p.id} ${p.title}` : p.title} url={p.url} />
              </Inline>
            ))}
          </Group>
        ) : null}

        {graph.deployments.length ? (
          <Group title="Deployments">
            {graph.deployments.map((d, i) => (
              <Inline key={`dep-${i}`} space="space.100" alignBlock="center">
                {d.state ? <Lozenge appearance={DEPLOY_TONE[d.state] ?? 'default'}>{words(d.state)}</Lozenge> : null}
                <Linked text={d.environment ? `${d.name} to ${d.environment}` : d.name} url={d.url} />
              </Inline>
            ))}
          </Group>
        ) : null}

        {graph.goals.length ? (
          <Group title="Goals this work moves">
            {graph.goals.map((g, i) => (
              <Linked key={`goal-${i}`} text={g.name} url={g.url} />
            ))}
          </Group>
        ) : null}

        {graph.assigneeTeams.length || graph.commenters.length ? (
          <Group title="People">
            {graph.assigneeTeams.length ? <Text size="small">Assignee's teams: {graph.assigneeTeams.join(', ')}</Text> : null}
            {graph.commenters.length ? (
              <Text size="small">
                Commented in the last 30 days: {graph.commenters.map((c) => `${c.name} (${c.comments})`).join(', ')}
              </Text>
            ) : null}
          </Group>
        ) : null}

        {!unavailable && empty.length ? (
          <Text size="small" color="color.text.subtlest">
            No {empty.join(', ')} linked yet.
          </Text>
        ) : null}

        {graph.notes.length ? (
          <SectionMessage appearance="information" title="Some context could not be read">
            <Stack space="space.050">
              {graph.notes.map((n) => (
                <Text key={n}>{n}</Text>
              ))}
            </Stack>
          </SectionMessage>
        ) : null}
      </Stack>
    </Box>
  );
}

function App() {
  const [result, setResult] = useState<ItemResult | null>(null);
  const load = useCallback(() => {
    setResult(null);
    call<ItemResult>('checkItem')
      .then(setResult)
      .catch(() => setResult({ ok: false, error: 'Preflight could not reach Jira. Try again shortly.' }));
  }, []);
  useEffect(load, [load]);

  if (!result) return <Loading label="Checking this work item" />;
  if (!result.ok) return <ErrorNotice message={result.error} onRetry={load} />;

  const s = STATE[result.state];
  return (
    <Stack space="space.200">
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={s.tone} isBold>
            {s.label}
          </Lozenge>
          <Text>{s.text}</Text>
        </Inline>
        {result.findings.map((f) => (
          <Inline key={f.id} space="space.100" alignBlock="start">
            <Lozenge appearance={SEVERITY[f.severity].tone}>{SEVERITY[f.severity].label}</Lozenge>
            <Text>
              <Text weight="semibold">{f.title}:</Text> {f.detail}
            </Text>
          </Inline>
        ))}
      </Stack>
      <GraphContext graph={result.graph} />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
