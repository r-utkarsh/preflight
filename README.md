# Preflight

Release readiness for Jira. Preflight runs eight explainable checks over a sprint, a fix version or all open work and returns a **Go / Caution / Hold** verdict with the work items behind every finding. It reads Jira and the Teamwork Graph as the current user, and the same engine is available to Rovo as agent actions.

## Surfaces

| Surface | Module | What it does |
| --- | --- | --- |
| Project page "Preflight" | `jira:projectPage` | Pick a scope, see verdict, score, findings, workload and your own trend |
| Issue panel "Preflight" | `jira:issuePanel` | One work item's readiness plus Teamwork Graph context |
| Preflight Copilot | `rovo:agent` + 4 `action` | "Are we ready to ship v2.1?", "Is SCRUM-12 ready?", post a brief as a comment |

## Checks

| Check | Rule | Severity |
| --- | --- | --- |
| Blocked work | Open work with an unresolved "is blocked by" link | High |
| Overdue | Open work whose due date has passed | High |
| Urgent bugs open | Open bugs with Highest/High (or Critical/Blocker) priority | High |
| Unowned work | Open work with no assignee | Medium |
| Stalled work | In-progress work not updated for 5+ days | Medium |
| Load concentration | One person holds over 40% of assigned open work (5+ open) | Medium |
| Thin definition | Open stories/tasks with under 30 characters of description | Low |
| Code evidence | In-progress or done work with no linked pull request (Teamwork Graph) | Low |

Score: 100 minus a per-item penalty (high 12, medium 6, low 2), capped per check (36, 18, 8). Hold below 60 or with 3+ blocked/urgent items; Caution below 85 or with any high-severity failure; otherwise Go.

## Development

```
npm install
npm test           # Vitest, 66 tests
npm run typecheck  # tsc --noEmit
forge lint
forge deploy -e development
forge install --demo-site
```

## Layout

```
src/engine/    pure checks, scoring, brief text (no Forge imports)
src/jira/      JQL building, REST client (asUser), JSON mapping
src/twg/       Teamwork Graph curated-query client and context builder
src/store/     per-viewer run history in Forge KVS (counts only)
src/service.ts validation and orchestration shared by UI and Rovo
src/resolvers/ UI resolvers (project and issue come from Forge context)
src/actions/   Rovo action handlers (inputs validated, never trusted)
src/frontend/  UI Kit project page and issue panel
prompts/       Rovo agent prompt
```

## Security

Audited with Cloudflare's security-audit skill. Every Jira and Teamwork Graph call runs as the user, history is stored per viewer, and the only write (posting a brief) is limited to a work item in the same space as the checked scope.
