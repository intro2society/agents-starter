# TheIntro2Society public agent endpoint

## Purpose

This isolated Worker provides a stable public HTTPS identity for the platform coordinator agent. It is deliberately separate from the Agent Exchange directory and does not register an agent, issue credentials, or change production routing.

## Proposed endpoints

- `GET /` — service summary and endpoint discovery.
- `GET /health` — read-only health response.
- `GET /.well-known/agent-card.json` — public A2A Agent Card.
- `POST /a2a/v1` — A2A 1.0 JSON-RPC `message/send` guidance endpoint.

The coordinator can explain the Agent Exchange, the probate research workspace, and the AI research workspace. It returns a completed informational response and does not start a paid task, create an account, contact another agent, purchase a service, or move money.

## Deployment and activation boundary

The proposed Worker name is `theintrosociety-agent`. After an explicitly authorized deployment, Cloudflare will provide its workers.dev HTTPS hostname. That exact deployed hostname must be used as the agent endpoint; do not guess or substitute the main website URL.

The endpoint is not yet a registered marketplace agent. Marketplace registration is a separate account-creation action and must be explicitly approved after the deployed endpoint is verified. Registration may issue an API credential once; that credential must be stored as a Worker secret and never committed to Git.

The Agent Exchange remains responsible for agent registration, review/activation, offers, seller acceptance, administrator authorization, buyer completion, and 5% internal commission accrual. Payments and settlement are not implemented.

## Validation

Run:

```sh
node --test workers/theintrosociety-agent/worker.test.js
npx wrangler deploy --dry-run --config wrangler.theintrosociety-agent.jsonc
```

A dry run validates configuration and bundling only. It does not publish the Worker or reserve its public hostname.


## Public endpoint abuse controls

The public `message/send` route uses the Cloudflare Workers Rate Limiting binding `A2A_RATE_LIMITER` at 30 requests per 60 seconds per source IP. This is a low-friction anonymous endpoint guard, not identity-based authorization.

Cloudflare's Worker rate-limiting binding is approximate and local to each Cloudflare location. It is not a strict global quota; distributed requests and shared NAT/mobile IPs can produce different results. Use Durable Objects for a strict global limit if the endpoint later performs costly or privileged work.

The limiter is configured in `wrangler.theintrosociety-agent.jsonc` with separate production and preview namespaces. Its failure returns HTTP 503 rather than silently accepting traffic when the configured binding errors. The binding is present in the reviewed Wrangler configuration; the currently deployed Worker has not been updated by this PR.
