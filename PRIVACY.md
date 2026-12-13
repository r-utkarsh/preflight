# Preflight privacy policy

Preflight is an Atlassian Forge app that checks whether a Jira release scope is ready to ship.

## What the app reads

- Jira work items in the project and scope you choose: key, summary, status, priority, assignee, due date, labels, links, description length and fix version.
- Teamwork Graph links between those work items and pull requests or deployments.
- The Atlassian account ID of the person using the app.

## What the app stores

- A short run history (readiness score, date and finding counts) in Forge storage, which Atlassian hosts.
- History is keyed per user, so one person cannot see another person's run counts.
- The app keeps at most 12 runs per project, scope and user.

## What the app writes

- A readiness brief comment on a work item, only when you ask for it through the Preflight Copilot agent.

## What leaves Atlassian

Nothing. Preflight makes no calls to external servers, uses no analytics and has no third-party services. All processing runs on Atlassian's Forge platform.

## Retention and deletion

Run history is deleted when the app is uninstalled. Comments the app posts stay on the work item until a user removes them in Jira.

## Contact

Questions: utkarsh.rastogi.dev@gmail.com
