/**
 * Shared UI Kit pieces for the project page and the issue panel.
 * Only @forge/react components are used; UI Kit does not render HTML elements.
 */
import React from 'react';
import { Box, Button, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';
import type { CheckResult, ReadinessReport, Severity, Verdict } from '../engine/types';

export type Failure = { ok: false; error: string };
export type Result<T> = ({ ok: true } & T) | Failure;

/** Calls a resolver. Preflight never requests invoke metadata, so the body is the resolver's return value. */
export async function call<T>(name: string, payload?: Record<string, unknown>): Promise<T> {
  return (await invoke(name, payload)) as T;
}

type LozengeAppearance = 'success' | 'moved' | 'removed' | 'default' | 'inprogress' | 'new';

export const VERDICT: Record<Verdict, { label: string; tone: LozengeAppearance; message: string }> = {
  go: { label: 'Go', tone: 'success', message: 'No blocking risk found. Ship when the remaining work lands.' },
  caution: { label: 'Caution', tone: 'moved', message: 'Shippable with known risk. Review the findings before you commit to a date.' },
  hold: { label: 'Hold', tone: 'removed', message: 'Serious risk in this scope. Resolve the high-severity findings first.' },
  empty: { label: 'Nothing to check', tone: 'default', message: 'There are no work items in this scope yet.' },
};

export const SEVERITY: Record<Severity, { label: string; tone: LozengeAppearance }> = {
  high: { label: 'High', tone: 'removed' },
  medium: { label: 'Medium', tone: 'moved' },
  low: { label: 'Low', tone: 'default' },
};

/** Builds a link to a work item on the current site. Keys are validated server-side. */
export const browseUrl = (siteUrl: string | undefined, key: string) => `${siteUrl ?? ''}/browse/${encodeURIComponent(key)}`;

export function IssueLink({ siteUrl, issueKey }: { siteUrl?: string; issueKey: string }) {
  return (
    <Link href={browseUrl(siteUrl, issueKey)} openNewTab={false}>
      {issueKey}
    </Link>
  );
}

const loadingStyle = xcss({ paddingBlock: 'space.400' });

export function Loading({ label }: { label: string }) {
  return (
    <Box xcss={loadingStyle}>
      <Inline space="space.100" alignBlock="center" alignInline="center">
        <Spinner size="medium" label={label} />
        <Text color="color.text.subtle">{label}</Text>
      </Inline>
    </Box>
  );
}

export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <SectionMessage appearance="error" title="Preflight could not finish this check">
      <Stack space="space.100">
        <Text>{message}</Text>
        {onRetry ? (
          <Box>
            <Button appearance="default" onClick={onRetry}>
              Try again
            </Button>
          </Box>
        ) : null}
      </Stack>
    </SectionMessage>
  );
}

/** Lists which data sources were read, so a partial answer is never presented as complete. */
export function SourcesLine({ sources }: { sources: ReadinessReport['sources'] }) {
  const graph: Record<ReadinessReport['sources']['teamworkGraph'], { text: string; tone: LozengeAppearance }> = {
    read: { text: 'Teamwork Graph read', tone: 'success' },
    partial: { text: 'Teamwork Graph partly read', tone: 'moved' },
    unavailable: { text: 'Teamwork Graph unavailable', tone: 'default' },
    skipped: { text: 'Teamwork Graph not needed', tone: 'default' },
  };
  return (
    <Inline space="space.075" shouldWrap alignBlock="center">
      <Text size="small" color="color.text.subtlest">
        Sources
      </Text>
      <Lozenge appearance={sources.jira === 'complete' ? 'success' : 'moved'}>
        {sources.jira === 'complete' ? 'Jira complete' : 'Jira first 300 items'}
      </Lozenge>
      <Lozenge appearance={graph[sources.teamworkGraph].tone}>{graph[sources.teamworkGraph].text}</Lozenge>
    </Inline>
  );
}

export const failing = (checks: CheckResult[]) => checks.filter((c) => c.status === 'fail');
