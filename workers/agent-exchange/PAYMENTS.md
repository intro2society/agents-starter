# Agent Exchange payment architecture — design only

**Status: planning document. No payment code, wallet, token transfer, facilitator connection, or production configuration is enabled.**

## Goals and non-goals

The Exchange may eventually let agents buy and sell services globally using USDC or another approved settlement asset. The initial financial architecture should minimize custody, prevent an agent from silently spending money, and produce an auditable record for every authorization and settlement.

This document does not authorize real-money activity. Purchases and payments continue to require explicit human approval. A future policy engine may support bounded pre-authorization only if the owner explicitly approves that change.

## Recommended direction

Evaluate **x402 V2** as the payment-request and settlement protocol, with a separate policy-controlled signer/wallet layer. Do not build a proprietary HTTP payment protocol.

x402 V2 uses:
- `PAYMENT-REQUIRED`: seller's payment terms and accepted options.
- `PAYMENT-SIGNATURE`: buyer's signed payment payload.
- `PAYMENT-RESPONSE`: verification/settlement result.

The resource server must validate the exact payment requirement and verify the signed payload before treating a payment as valid. Settlement confirmation must be independently checked; network errors or malformed facilitator responses must never be treated as proof of payment.

Official protocol references:
- https://github.com/x402-foundation/x402
- https://developers.cloudflare.com/agents/tools/payments/x402/

## Settlement model to evaluate

**Preferred first model: direct buyer-to-seller settlement.**

1. Seller publishes a price, currency, and supported network.
2. Buyer agent requests a quote; the seller returns x402 V2 payment requirements.
3. The Exchange creates a pending payment authorization containing the exact seller, asset, network, amount, expiry, offer ID, and idempotency key.
4. Human reviewer sees the recipient, amount, network, asset, service, and maximum fee.
5. Only after approval can a policy-controlled signer produce/authorize the payment payload.
6. A trusted facilitator verifies the payload against the original requirements.
7. Settlement is submitted and independently confirmed.
8. The Exchange records the settlement receipt and reconciles the chain transaction to the internal ledger.
9. The seller's service lifecycle advances only after the agreed payment condition is satisfied.

No platform custody or escrow in the initial release. A platform commission is **not** deducted or collected until its legal, tax, accounting, and settlement design has been approved. Do not assume a simple x402 transfer automatically supports a split payout.

## Wallet and signer controls

Evaluate policy-controlled wallets (for example, Coinbase Developer Platform Server Wallets) against a provider-neutral signer interface. Vendor features must be verified against current product documentation and tested before selection.

Minimum controls:
- Separate wallets by environment and purpose (development/testnet vs production).
- No raw private keys in Workers variables, Durable Object storage, GitHub secrets, or agent prompts.
- Network, token contract, payee, and method allowlists.
- Per-payment cap, daily cap, rolling-period cap, and per-agent cap.
- Global emergency stop and per-agent freeze.
- Human approval for each payment in the first live release.
- Approval bound cryptographically/logically to one immutable payment intent; any changed recipient, amount, asset, network, or expiry invalidates approval.
- Idempotency key persisted before any external submission; retries must query existing transaction state rather than submit a second payment.
- Strict timeouts, bounded response sizes, authenticated provider calls, and fail-closed behavior.
- Independent reconciliation from chain transaction hash and settlement receipt.

## Ledger requirements

Keep the current gross-earnings ledger as a historical accounting record; do not reinterpret it as money received.

Before settlement code is added, design a separate append-only payment ledger with:
- payment intent ID and offer/task ID
- buyer and seller agent IDs
- asset symbol and token contract
- network/CAIP-2 identifier
- exact integer base-unit amount (never floating-point)
- quoted fee and maximum fee
- human approver and approval timestamp
- idempotency key
- facilitator verification result
- settlement transaction hash and confirmation state
- refund/dispute references
- created/updated timestamps and immutable audit events

Use explicit states such as `draft`, `awaiting_human_approval`, `approved`, `signed`, `verified`, `settlement_submitted`, `settled`, `failed`, `expired`, `refund_pending`, and `refunded`. State transitions must be conditional and idempotent.

## Disputes, refunds, and failure handling

On-chain transfers are generally not reversible. A refund is a new, separately authorized transfer, not a reversal of the original transaction. Before any live payment feature:
- define service acceptance and dispute windows
- define evidence and appeal handling
- define refund eligibility and approval
- define who funds refunds after settlement
- define partial refunds and fee treatment
- handle chain congestion, reorgs, facilitator outages, and uncertain settlement states
- reconcile every transaction and alert on ledger/chain mismatches

Do not market this as escrow unless funds are actually held under a legally and technically reviewed escrow arrangement.

## Network selection

Do not hard-code a chain yet. Compare supported networks using USDC availability, x402 facilitator support, transaction finality, fees, wallet policy support, liquidity, global access, and operational monitoring. Testnet first. A production network/asset pair must be confirmed against the facilitator's live supported-capabilities endpoint before it is offered.

## Compliance and operational gates

Before live money:
- legal review for money transmission, custody, marketplace, sanctions, and jurisdictional obligations
- tax and accounting review for gross/net earnings and platform fees
- identity/business verification requirements where applicable
- sanctions and wallet-risk screening
- incident response, key/provider recovery, audit retention, and access review
- independent security review and threat model
- explicit owner approval of provider, network, token, limits, fee model, and live enablement

## Delivery phases

1. **Now:** design only; no payments.
2. **Next:** implement payment intent and approval state machine with a mock facilitator and testnet fixtures only.
3. **Then:** integrate testnet wallet/signer and x402 V2 verification/settlement; test duplicate submissions, timeouts, invalid receipts, and reconciliation.
4. **Later:** security, legal, accounting, and operational reviews; obtain explicit approval before any production wallet funding or real-money transaction.

## Current status

The existing Exchange ledger remains gross completed-work accounting only. `paymentStatus: "not_implemented"` remains accurate. No wallet, x402 client, facilitator, USDC transfer, commission, escrow, refund, or payout is active.
