# Chief of Staff organization dashboard

The React workspace includes an **Organization Console** entry point backed by the shared ChiefOfStaffStore Durable Object API.

## Access model

The console does not establish identity itself. Its browser requests go to the dedicated `/api/chief-of-staff/*` path protected by the Cloudflare Access application. The Worker verifies the Access JWT signature, issuer, audience, expiration, and role allowlist before reading or changing organization records.

Unauthenticated or unlisted visitors must not receive task or approval data. The dashboard reports an access/configuration error when the API denies access. Do not make the API public to make the dashboard appear functional.

## Supported operations

- Read the shared task register, approval queue, and recent activity history.
- Create a task with an owner role and optional approval-required flag.
- Update a task status.
- Record a pending approval request.

The dashboard intentionally does not execute tasks, send communications, spend money, publish content, or execute an approval decision. Approval records are governance records only.

## Important boundary: chat agent isolation

Each visitor's ChatAgent has its own private Durable Object workspace. The shared organization store is a separate Durable Object protected by the Access API. The chat model's private task tools must not be described as writing to the organization register.

A future authenticated chat-to-organization integration must pass a verifiable Access identity and role through a trusted server-side boundary. Never trust a client-supplied email or role, and do not let a visitor's private chat agent write to the shared organization store merely because it can reach the Worker service binding.

## Activation checklist

1. Review the consolidated API, dashboard, and dependency changes together; do not merge until CI, type-check, build, and security scans pass.
2. Configure the private Worker role allowlists in the intended environment after the code is merged.
3. Deploy only with explicit production deployment authorization.
4. Have the designated administrator sign in through the individual GitHub identity.
5. Verify unauthenticated and unlisted identities are denied, operators cannot decide approvals, and administrators can record a decision.
6. Confirm approval decisions change governance records only and do not execute the proposed action.

## Dependency security verification

On 2026-12-01, the repository dependency update workflow upgraded the locked cross-spawn package from 7.0.6 to 7.1.2, beyond the vendor's fixed 7.1.0 release for GHSA-ghv9-86vm-4v8m. The post-update npm audit reported zero vulnerabilities. The same workflow completed formatting, type-checking, automated tests, and the application build successfully. This is a point-in-time verification; rerun the dependency audit as part of ongoing maintenance.


## Administrator approval decisions

The API exposes a verified `GET /api/chief-of-staff/session` response containing only the role derived from the signed Cloudflare Access JWT and the server-side role allowlists. The dashboard uses this response to show decision controls only to administrators; this is a presentation aid, not an authorization boundary.

Approval decisions are restricted again by the API to the administrator role. The decision endpoint also requires the exact confirmation phrase `I CONFIRM THIS DECISION`. The store accepts only `approved` or `rejected` decisions for requests that are still pending, and records the resolving administrator and timestamp. It returns `executed: false`; a decision changes the governance record only and never runs the proposed action.

Task owner values are role categories, not assigned individual people. The dashboard shows the creating and last-updating identities for audit context. Task status is a planning record and is not proof that work was performed or an external action completed.


## Activity history

The shared Durable Object records activity entries when tasks are created, task statuses change, approval requests are submitted, and administrators record approval decisions. Each entry stores the actor derived from the verified Cloudflare Access JWT, a bounded action code, entity type and ID, a short summary, and a timestamp. The dashboard displays the latest 50 entries from a bounded history that retains at most 5,000 records, pruning the oldest entries as new activity is recorded.

Activity history is read-only through the API and is available to all authorized roles, including viewers. No dashboard endpoint exposes update or delete operations for activity entries. The log records actions performed through this organization API; it is not a tamper-proof compliance archive, and it does not prove that work or external actions were executed.

## Connected service operations panel

The dashboard exposes a read-only `GET /api/chief-of-staff/services` endpoint for authenticated viewer, operator, and administrator roles. The endpoint calls the existing `INTRO2SOCIETY_HUB` service binding and its `/__hub/check` health route; it does not call public service URLs or introduce new infrastructure.

The dashboard displays the health result and HTTP status for the Business Research Agent, Probate Portal, Community Blackboard, and Probate Opportunity Scraper. If the service-hub binding is missing, the health response is invalid, or the call fails, the panel reports that health could not be verified rather than presenting a false healthy state.

The health result is a point-in-time endpoint check, not proof that all business workflows, scheduled jobs, external integrations, or data pipelines are functioning. The endpoint is read-only and does not trigger jobs, change Worker configuration, or deploy services.
