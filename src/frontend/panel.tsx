/**
 * Issue panel: readiness of one work item and its Teamwork Graph context.
 */
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, { Box, Heading, Inline, Link, Lozenge, SectionMessage, Stack, Text, xcss } from '@forge/react';
import type { ItemCheck } from '../service';
import { call, ErrorNotice, Loading, SEVERITY, type Result } from './shared';

type ItemResult = Result<ItemCheck>;

const STATE = {
  clear: { label: 'Ready', tone: 'success' as const, text: 'No readiness issues found on this work item.' },
  attention: { label: 'Needs attention', tone: 'moved' as const, text: 'Worth fixing before release.' },
  'at-risk': { label: 'At risk', tone: 'removed' as const, text: 'This item could hold up the release.' },
};

const group = xcss({ paddingBlockStart: 'space.150' });

function Group({ title, empty, children, count }: { title: string; empty: string; count: number; children: React.ReactNode }) {
  return (
    <Box xcss={group}>
      <Stack space="space.075">
        <Heading size="xsmall" as="h4">
          {title}
        </Heading>
        {count === 0 ? (
          <Text size="small" color="color.text.subtlest">
            {empty}
          </Text>
        ) : (
          children
        )}
      </Stack>
    </Box>
  );
}

function Linked({ text, url }: { text: string; url: string | null }) {
  return url ? <Link href={url}>{text}</Link> : <Text>{text}</Text>;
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
  const g = result.graph;
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance={s.tone} isBold>
          {s.label}
        </Lozenge>
        <Text color="color.text.subtle">{s.text}</Text>
      </Inline>

      {result.findings.length ? (
        <Stack space="space.075">
          {result.findings.map((f) => (
            <Inline key={f.id} space="space.100" alignBlock="center">
              <Lozenge appearance={SEVERITY[f.severity].tone}>{SEVERITY[f.severity].label}</Lozenge>
              <Text>
                <Text weight="semibold">{f.title}</Text>: {f.detail}
              </Text>
            </Inline>
          ))}
        </Stack>
      ) : null}

      <Group title="Pull requests" count={g.pullRequests.length} empty="None linked in Teamwork Graph.">
        {g.pullRequests.map((p, i) => (
          <Inline key={`pr-${i}`} space="space.100" alignBlock="center">
            {p.status ? <Lozenge appearance={p.status === 'MERGED' ? 'success' : p.status === 'DECLINED' ? 'removed' : 'inprogress'}>{p.status.toLowerCase()}</Lozenge> : null}
            <Linked text={p.id ? `#${p.id} ${p.title}` : p.title} url={p.url} />
          </Inline>
        ))}
      </Group>

      <Group title="Deployments" count={g.deployments.length} empty="No deployments linked yet.">
        {g.deployments.map((d, i) => (
          <Inline key={`dep-${i}`} space="space.100" alignBlock="center">
            {d.state ? <Lozenge appearance={d.state === 'SUCCESSFUL' ? 'success' : d.state === 'FAILED' || d.state === 'ROLLED_BACK' ? 'removed' : 'inprogress'}>{d.state.toLowerCase().replace('_', ' ')}</Lozenge> : null}
            <Linked text={d.environment ? `${d.name} → ${d.environment}` : d.name} url={d.url} />
          </Inline>
        ))}
      </Group>

      <Group title="Goals this moves" count={g.goals.length} empty="Not linked to a goal.">
        {g.goals.map((goal, i) => (
          <Linked key={`goal-${i}`} text={goal.name} url={goal.url} />
        ))}
      </Group>

      <Group title="People involved (last 30 days)" count={g.commenters.length + g.assigneeTeams.length} empty="No recent comments.">
        {g.assigneeTeams.length ? (
          <Text size="small">
            Assignee's teams: {g.assigneeTeams.join(', ')}
          </Text>
        ) : null}
        {g.commenters.map((c) => (
          <Text key={c.name} size="small">
            {c.name}: {c.comments} comment{c.comments === 1 ? '' : 's'}
          </Text>
        ))}
      </Group>

      {g.notes.length ? (
        <SectionMessage appearance="information" title="Some Teamwork Graph context is missing">
          <Stack space="space.050">
            {g.notes.map((n) => (
              <Text key={n}>{n}</Text>
            ))}
          </Stack>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
