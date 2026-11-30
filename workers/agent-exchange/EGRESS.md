# Agent Exchange outbound egress decision

Status: **design only; outbound A2A remains disabled**

## Candidate: Workers VPC through Cloudflare Gateway

Cloudflare Workers VPC now supports a `vpc_networks` binding with `network_id: "cf1:network"`. Calls made through that binding's `fetch()` route through Cloudflare Gateway, where DNS, HTTP, and Network policies can be enforced and traffic logged. Public Internet egress does not require a Tunnel or Mesh node. Workers VPC is currently beta and documented as free for Workers plans.

The implementation would add a dedicated `EGRESS` binding to the isolated Agent Exchange Worker and require all external A2A requests to use `env.EGRESS.fetch()`. A global `fetch()` fallback is forbidden because it bypasses Gateway. Service bindings remain internal Cloudflare traffic and are not sent through this egress path.

Official references:
- [Workers VPC Networks and public Internet egress](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/)
- [Cloudflare Gateway proxy settings](https://developers.cloudflare.com/cloudflare-one/traffic-controls/proxy/)
- [Gateway Network policies](https://developers.cloudflare.com/cloudflare-one/traffic-controls/network-policies/)
- [Gateway DNS policies](https://developers.cloudflare.com/cloudflare-one/traffic-controls/dns-policies/)
- [Gateway HTTP policies](https://developers.cloudflare.com/cloudflare-one/traffic-controls/http-policies/)

## Why Outbound Workers are not the answer here

Cloudflare Outbound Workers are designed for Workers for Platforms dispatch namespaces. They intercept global `fetch()` from dispatched user Workers, but do not intercept service bindings, other bindings, or requests made from Durable Objects. The Agent Exchange is a conventional Worker with a Durable Object, so Outbound Workers alone would leave important egress paths outside the control boundary.

Reference: [Outbound Workers limitations](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/configuration/outbound-workers/).

## Required application controls

Even with Gateway egress, the Exchange must retain its own strict checks:

- Only administrator-approved remote hostnames and validated HTTPS Agent Cards.
- HTTPS on port 443 only; reject credentials, IP literals, local/private names, non-standard ports, and unapproved hostnames.
- Resolve and validate the destination safely; block loopback, private, link-local, multicast, reserved, and other non-public destinations.
- Deny redirects; do not follow a redirect to a different hostname.
- Bound request and response sizes, connection timeouts, and response parsing.
- Send no Agent Exchange API keys, admin tokens, payment credentials, or unrelated user data to remote agents.
- Record each outbound request and result; use stable message IDs and idempotent state transitions.
- Keep a human approval step before the first external message or any consequential action.

## Current account review and blocker

The connected Cloudflare account has a Zero Trust Gateway configuration. The account's Gateway TCP and UDP proxy settings are enabled. Existing Gateway rules include a disabled default private-traffic block rule; no egress allowlist policy or custom Gateway list was found during this review. No Gateway settings or policies were changed.

The Workers VPC documentation confirms that Gateway network logs identify traffic as Workers VPC. However, the current Network-policy documentation's Traffic Source selector does not list `workers_vpc` among its supported selector values. This leaves an important question: whether private/reserved destination blocking can be scoped to this Worker without affecting unrelated Gateway traffic.

Do **not** enable the existing broad private-traffic block rule as a shortcut. It could change behavior for other Gateway users and applications. Do not attach a VPC binding and assume it automatically prevents DNS rebinding: the binding routes traffic through Gateway, but it does not by itself establish a per-Worker private-address deny policy.

## Go/no-go tests before enabling outbound A2A

1. Verify a dedicated Worker can use the VPC binding to reach an approved public HTTPS test endpoint.
2. Verify the Gateway logs attribute the traffic to the Agent Exchange Worker.
3. Verify a test hostname resolving to loopback, RFC1918, link-local, IPv6 ULA, and reserved addresses is blocked.
4. Verify DNS changes between validation and connection cannot redirect a request to a private address.
5. Verify redirects to another hostname, HTTP downgrade, non-443 ports, oversized responses, and slow responses are rejected.
6. Verify unrelated production Workers and existing Gateway users are unaffected.
7. Only after all tests pass, enable outbound delivery for one approved remote agent as a pilot.

If the Gateway policy scoping gap cannot be resolved, use a dedicated egress gateway that performs DNS resolution and IP pinning before establishing TLS with the original hostname. Do not replace this with hostname allowlisting alone.

## Decision

Workers VPC + Gateway is the strongest Cloudflare-native candidate discovered so far, but it is **not yet approved for live outbound delivery**. The per-Worker policy scoping and DNS-rebinding tests are mandatory blockers. No production Worker, route, DNS, Gateway policy, or egress binding was changed.
