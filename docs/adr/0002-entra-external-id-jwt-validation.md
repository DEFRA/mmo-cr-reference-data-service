# 2. Validate Microsoft Entra External ID access tokens with `jose` and a cached remote JWKS

Date: 2026-12-04

## Status

Accepted

## Context

The service must add Microsoft Entra External ID bearer-token authentication (PRD
`design/enable-entra/requirements/reference-data-service-entra-external-id-prd.md`, FR-001–FR-016,
SEC-001–SEC-009). Step 01's repository assessment confirmed **no JWT/JWKS/OIDC validation library
exists anywhere in this repository's dependencies**, and that `requireReadAccess`/`requireWriteAccess`
(`src/reference-data/controller/read-access.js` / `write-access.js`) are the only two request-level
authentication/authorization call sites, both delegating to an injected `authenticationClient`
implementing `createAuthenticationClientContract` (`src/common/contracts/authentication-client.js`).

Requirements driving the design:

- Validate JWT structure, digital signature, issuer, audience, expiration, not-before, and an
  explicit signing-algorithm allowlist (FR-008–FR-011; SEC-002).
- Use Entra's published OpenID Connect metadata and signing keys, supporting key rotation without a
  code change, with exactly one controlled refresh retry for an unknown signing key (FR-012–FR-014).
- Never fetch signing keys on every request; prevent uncontrolled refresh loops (§14.1, §20.2–20.3).
- Extract the stable identifier claim only after successful validation; never trust caller-supplied
  identity data (FR-015, SEC-003, SEC-009).
- Do not implement cryptography manually (Step 03 "Do Not" list).

The user confirmed the exact environment-variable configuration surface to reuse, matching an existing
sibling Catch Recording microservice's established Entra integration: `ENTRA_ISSUER`,
`ENTRA_OIDC_METADATA_URL`, `ENTRA_AUDIENCE`, `ENTRA_ALLOWED_ALGORITHMS` (default `RS256`),
`ENTRA_USER_ID_CLAIM` (default `oid`), `ENTRA_METADATA_REFRESH_INTERVAL_SECONDS` (background JWKS
cache lifetime), `ENTRA_MINIMUM_REFRESH_INTERVAL_SECONDS` (refresh cooldown), and
`ENTRA_REQUEST_TIMEOUT_MS` (HTTP timeout for metadata/JWKS retrieval) — already added to `src/config.js`
in Step 02 (and corrected in a follow-up commit once this convention was confirmed).

Alternatives considered:

- **`jsonwebtoken` + `jwks-rsa`**: two dependencies instead of one; `jsonwebtoken` has a long history of
  algorithm-confusion CVEs when misused and requires more manual wiring of key resolution.
- **`openid-client`**: a full OAuth2/OIDC client (authorization-code flows, token endpoints, dynamic
  client registration) — far more surface area than a resource server needs to validate bearer tokens.
- **Hand-rolled JWKS fetch/cache/verify**: explicitly disallowed by Step 03 ("Do not implement
  cryptography manually") and duplicates well-tested library behaviour.
- **`jose`** (chosen): zero runtime dependencies, actively maintained (panva/jose), used widely across
  the Node ecosystem, and its `createRemoteJWKSet()` helper natively implements exactly the caching,
  cooldown, and rotation semantics FR-012–FR-014 require — no custom cache needed for signing keys.

`jose`'s `createRemoteJWKSet(url, options)` resolver:

- Caches fetched keys for `cacheMaxAge` milliseconds (default 10 min) — satisfies "do not fetch signing
  keys on every request".
- Only re-fetches on an unmatched `kid` after `cooldownDuration` milliseconds have elapsed since the
  last fetch (default 30s) — satisfies "one controlled refresh" / refresh-storm prevention.
- Is a long-lived resolver: constructed once per resolved `jwks_uri` and passed directly to
  `jwtVerify()`, which performs structure, signature, `alg` allowlist, `iss`, `aud`, `exp`, and `nbf`
  validation in one call.

`jose` has no built-in OIDC discovery-document fetcher (confirmed via its published docs and current
community guidance), so a minimal discovery-document fetch/cache (`entra-metadata-resolver.js`) is
still required to resolve `jwks_uri` from `ENTRA_OIDC_METADATA_URL`, cached for
`ENTRA_METADATA_REFRESH_INTERVAL_SECONDS` to avoid re-fetching the metadata document itself on every
request.

Library version: `jose@6.2.18` (exact-pinned, matching this repository's convention of pinning
dependencies without `^`/`~`). `6.2.19` was excluded — published within the repository's `.npmrc`
`min-release-age=7` cooldown window at the time of this change.

## Decision

Add a new authentication sub-component under
`src/reference-data/validation/authentication/`, alongside the existing (soon-to-be-replaced) mock
Authentication Service client, implementing Entra access-token validation:

- **`entra-metadata-resolver.js`**: fetches and caches the Entra OIDC discovery document
  (`ENTRA_OIDC_METADATA_URL`), extracts `jwks_uri`, and lazily constructs/reuses a `jose`
  `createRemoteJWKSet()` resolver scoped to that URL. Metadata is cached for
  `entra.metadataRefreshIntervalSeconds`; the JWKS resolver's own `cacheMaxAge` and `cooldownDuration`
  are set from the same configuration (`cacheMaxAge` = metadata refresh interval, `cooldownDuration` =
  `entra.minimumRefreshIntervalSeconds`), and `timeoutDuration` from `entra.requestTimeoutMs`.
- **`entra-token-authenticator.js`**: a factory producing an object with the same `authenticate({
token, correlationId })` shape as the existing `authenticationClient` contract
  (`createAuthenticationClientContract`), so it can be wired into the existing
  `requireReadAccess`/`requireWriteAccess` call sites in a later step without changing their interface.
  It:
  - Rejects absent, non-Bearer, or empty tokens before attempting validation (fails closed, no network
    call).
  - Calls `jose.jwtVerify(token, jwksResolver, { issuer, audience, algorithms: allowedAlgorithms })`.
  - Extracts the configured identifier claim (`entra.identifierClaim`, default `oid`) from the verified
    payload only; a missing or non-string value is treated as an authentication failure, not a partial
    success.
  - Maps every `jose` verification error (signature, claims, algorithm, unknown/unreachable key) to the
    single existing `SERVICE_ERROR_CODES.UNAUTHORIZED` failure outcome with a safe, generic public
    message; the specific safe failure _reason_ is passed to the caller's structured logger as a
    category string only (e.g. `expired`, `signature`, `algorithm`, `issuer`, `audience`,
    `unknown-key`), never the token, header, or signing material.
  - Returns an actor shaped `{ actorId: <identifier claim value>, permissions: [] }` — an empty
    `permissions` array, since role-based authorization (User Profile Service integration) is out of
    scope for this step and is not derived from token claims (SEC bans role claims as an authorization
    source).

This component is **not yet wired into the production composition root**
(`src/reference-data/validation/index.js`) or the live request path: Step 03 is scoped to building and
fully testing the validator in isolation. Swapping it in for the current mock `authenticationClient`,
and introducing User Profile Service role-based authorization, are explicitly later steps (04/05) so
that mock removal and role enforcement land together, deliberately, rather than this step silently
changing live authentication behaviour.

This aligns with DEFRA standards precedence: no cryptography is hand-rolled (community best practice,
avoiding a known high-risk implementation mistake class); the stable identity claim is sourced only
from a cryptographically validated token (SEC-003); signing keys are never logged, and verification
failures never expose internal validation detail to callers (SEC-008).

## Consequences

### Positive

- A single, minimal, zero-dependency, actively maintained library handles signature/claims
  verification and JWKS caching/rotation/cooldown correctly, removing an entire class of
  hand-rolled-crypto risk.
- The new component's `authenticate()` shape matches the existing authentication contract exactly, so
  wiring it into the live request path in a later step is a drop-in composition-root change, not a
  call-site rewrite.
- Configuration (env var names, cache/cooldown semantics) matches an already-reviewed sibling Catch
  Recording microservice, reducing operational and review inconsistency across the product family.

### Negative / Trade-offs

- A discovery-document fetch/cache still has to be hand-written (jose has no OIDC discovery helper);
  mitigated by keeping it deliberately minimal (fetch + extract `jwks_uri` + TTL cache) and fully unit
  tested with a mocked `fetch`.
- The empty `permissions: []` on the new authenticator's actor means it **cannot yet pass** the
  existing `requireReadPermission`/`requireWritePermission` checks if wired in prematurely — this is
  intentional (prevents a silent authorization regression) but means this component is inert until
  Steps 04-05 complete the authorization model it is designed to support.

### Compliance & Governance

- DEFRA standard(s) referenced: DEFRA Security Standards (do not hand-roll cryptography; validate all
  external input; fail closed); `.github/instructions/security.instructions.md` (Authentication Service
  / token verification boundary); `.github/copilot-instructions.md` §3 step 6 (ADR required before an
  authentication-architecture change).
- Governance exception required: None — fully compliant. No deviation from an applicable DEFRA/GDS
  standard was made; the new dependency was Step-01-flagged, user-approved, and version-pinned outside
  the repository's own `min-release-age` cooldown.
