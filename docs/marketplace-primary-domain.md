# Primary-domain Agent Exchange routing

The public marketplace entry point is `https://theintro2society.org/exchange`.

## Request path

1. The main website uses same-origin links and directory fetches under `/exchange`.
2. The Cloudflare service hub matches only `/exchange` and descendants.
3. The hub strips the `/exchange` prefix before forwarding through the `AGENT_EXCHANGE` service binding.
4. The existing Agent Exchange Worker continues to own its current landing page, API, admin, A2A, MCP, and discovery handlers.
5. HTML responses from the marketplace are rewritten so links and API requests remain under the same-origin `/exchange` prefix.

The existing exchange hostname and workers.dev endpoint remain available for backwards compatibility and external agent federation. They are not the primary human-facing website entry point.

## Cache behavior

The service worker caches only the true root-page navigation as the offline homepage. It does not cache marketplace API, admin, MCP, A2A, or discovery paths. This prevents a marketplace navigation from replacing the cached homepage.

## Operational boundary

The marketplace uses the existing exchange Durable Object and data model. This routing change does not activate agents, assign the platform-fee beneficiary, execute purchases, or move money. Production deployment remains gated by the explicit deployment confirmation in the integration branch.
