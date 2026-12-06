# Preflight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Preflight, a Forge app that gives a Go / Caution / Hold release-readiness verdict for a Jira scope, in a project page, an issue panel and a Rovo agent.

**Architecture:** One pure TypeScript readiness engine (`src/engine/*`) with no Forge imports. Thin adapters feed it: `src/jira/*` (REST via `api.asUser()`), `src/twg/*` (Teamwork Graph curated queries via `api.asUser().requestTeamworkGraph`), `src/store/*` (KVS). Two entry points call the same service layer: UI resolvers (`src/resolvers`) and Rovo actions (`src/actions`). Diagram: `.archify/architecture-preflight-20261207-023500/preflight.html` (archify finalize: all gates pass).

**Tech Stack:** Forge (nodejs24.x, arm64), TypeScript, `@forge/api` 8.5.x, `@forge/resolver`, `@forge/kvs`, `@forge/react` 12.x (UI Kit), `@forge/bridge`, Vitest.

**Spec:** `PROJECT_BRIEF.md`

## Global Constraints

- Native Forge only. No external egress, no Supabase, no OpenRouter, no Forge LLM.
- Every Jira and TWG call runs `asUser()`. KVS is the only `asApp` storage access.
- UI uses only `@forge/react` components. No HTML elements.
- TWG operation names: `preflight_<operation>`, operation ≥ 4 chars. `first` ≤ 25.
- KVS stores counts/scores per scope only. No summaries, names or descriptions.
- Actions read `accountId` from `context`, never from inputs. Issue keys validated with `^[A-Z][A-Z0-9_]+-\d+$`.
- The only write is `preflight-post-brief` (actionVerb CREATE), comment on one work item.
- Agent name ≤ 30 chars. Scopes least-privilege (see manifest task).

## Review Focus

1. Project with zero sprints/versions/issues: page must show the "All open work" scope and a "nothing to check" empty state, not an error.
2. TWG returns HTTP 200 with `errors` or is rate-limited: treat as "not read", never as "no PRs"; Jira checks still produce a verdict.
3. Scope with > 100 issues: paginate JQL with `nextPageToken`, cap at 300 and disclose truncation.
4. Malicious/odd inputs from Rovo (lowercase key, JQL fragments in a version name, huge strings): validate and quote, reject cleanly.
5. Viewer without permission on a linked blocker issue: link appears without status; treat unknown status as unresolved but label it.

---

## File Structure

```
preflight/
  manifest.yml
  package.json, tsconfig.json, vitest.config.ts
  prompts/agent.md                      Rovo agent prompt
  src/index.ts                          exports handler + action handlers
  src/engine/types.ts                   IssueSnapshot, Finding, Report types
  src/engine/checks.ts                  8 checks, pure
  src/engine/score.ts                   score + verdict
  src/engine/brief.ts                   ADF + plain text brief
  src/jira/jql.ts                       scope -> JQL, quoting
  src/jira/client.ts                    search, versions, comment (asUser)
  src/jira/map.ts                       raw Jira issue -> IssueSnapshot
  src/twg/client.ts                     twg(), twgAll(), queries
  src/twg/context.ts                    per-issue graph context
  src/store/history.ts                  KVS run history
  src/service.ts                        listScopes, runScope, checkItem, postBrief
  src/resolvers/index.ts                UI resolver definitions
  src/actions/index.ts                  Rovo action handlers + validation
  src/frontend/project.tsx              project page UI
  src/frontend/panel.tsx                issue panel UI
  src/frontend/components.tsx           shared UI pieces
  test/*.test.ts                        Vitest
```

## Tasks

### Task 1: Toolchain
- [ ] Add TypeScript, Vitest, `@forge/api`, `@forge/kvs`, types; `tsconfig.json` (strict, jsx react-jsx), `npm test`, `npm run typecheck`.
- [ ] Verify: `npx tsc --noEmit` and `npx vitest run` exit 0 on an empty suite.

### Task 2: Engine (TDD)
- [ ] Write `test/checks.test.ts`: fixtures for each check (blocked, overdue, urgent bug, unowned, stalled ≥5 days, load concentration >40% with ≥5 open, thin definition <30 chars, missing code evidence only when TWG read ok).
- [ ] Write `test/score.test.ts`: weights High 12 / Medium 6 / Low 2 per item, capped per check (High 36, Medium 18, Low 8); score = clamp(100 − penalty, 0, 100); verdict Hold if any High check fails with score < 60 or blocked/urgent present ≥ 3, Caution if score < 85 or any High, else Go. Empty scope → verdict `Empty`.
- [ ] Run, see failures. Implement `checks.ts`, `score.ts`. Run, see pass.

### Task 3: JQL and mapping (TDD)
- [ ] Tests: scope `open` → `project = "KEY" AND statusCategory != Done`; `sprint` → `project = "KEY" AND sprint in openSprints()`; `version:<id>` → `fixVersion = <numeric id>`; reject non-numeric version ids and invalid project keys. Mapping of `issuelinks`, `statusCategory`, priority, due date, ADF description length.
- [ ] Implement `jql.ts`, `map.ts`.

### Task 4: TWG client (TDD with mocked `@forge/api`)
- [ ] Tests: op name prefixing, HTTP-200-with-errors = failure, retry on `RATE_LIMIT` max 2 retries, paging stops on `hasNextPage=false`, cap pages, thrown errors become `{ok:false}`.
- [ ] Implement `client.ts`, `context.ts`.

### Task 5: Service, store, resolvers, actions (TDD for validation + brief)
- [ ] Tests: action input validation, brief text contains verdict/score/top findings and no more than 10 keys; history keeps last 12.
- [ ] Implement `history.ts`, `service.ts`, `resolvers/index.ts`, `actions/index.ts`, `brief.ts`, `index.ts`.

### Task 6: Manifest + UI
- [ ] Manifest: `jira:projectPage`, `jira:issuePanel`, `rovo:agent`, 4 `action`, functions, resources; scopes `read:jira-work`, `write:jira-work`, `storage:app`, TWG scopes from brief.
- [ ] UI Kit pages with loading, empty, error, partial-data states.
- [ ] Verify: `forge lint` zero errors, `tsc --noEmit`, tests pass.

### Task 7: Deploy + verify (Phase 6)
- [ ] `forge deploy --non-interactive -e development`, `forge install --demo-site`, check logs, call resolvers on seeded data.
