# 3. Accept workforce-tenant tokens and classify callers as user or staff

Date: 2026-12-12

## Status

Proposed (set to Accepted when merged)

Extends [ADR 0002](./0002-entra-external-id-jwt-validation.md) (Entra External ID JWT validation). It does
not replace or supersede it: the `jose` verification approach, cached remote JWKS, algorithm allow-list and
safe-failure behaviour decided there remain in force and are reused per tenant.

## Context

The service validates Microsoft Entra access tokens from a single issuer, audience and OIDC metadata URL
(`ENTRA_ISSUER`, `ENTRA_AUDIENCE`, `ENTRA_OIDC_METADATA_URL`). The Web Administration Portal calls this
service with a **staff** member's access token issued by the organisation's **workforce tenant**, while
fishers use tokens from the existing **customer (user) tenant**. The Catch Recording Service also forwards
the caller's own token unchanged when it needs reference data, so one staff token must be accepted across
the Catch Recording, Reference Data and User Profile services with the same configuration model.

Staff and fishers are different principals issued by different tenants with different signing keys.
Constraints: DEFRA security standards, Secure by Design (fail closed, validate every input), no secrets in
source, no change to the authentication interface seen by controllers, and unchanged module boundaries
(the concrete authenticator is imported only inside `src/reference-data/validation/authentication/`).

Alternatives considered:

- **(a) A second deployment of this service for staff.** Rejected: duplicates infrastructure, data
  hydration and operations for no security benefit.
- **(b) Trusting a role or group claim in the token to identify or authorise staff.** Rejected: privileges
  would depend on token claims rather than the User Profile Service, and a claim could be used to elevate a
  user.
- **(c) A gateway or token-exchange service converting staff tokens.** Rejected: adds a new trust component
  and a new architecture, and breaks transparent token forwarding between services.

## Decision

Accept tokens from **two explicitly configured trusted tenants, one per caller kind** (`user`, `staff`).

- Configuration is two flat variable sets: `ENTRA_USER_ISSUER`, `ENTRA_USER_AUDIENCE`,
  `ENTRA_USER_OIDC_METADATA_URL` and `ENTRA_STAFF_ISSUER`, `ENTRA_STAFF_AUDIENCE`,
  `ENTRA_STAFF_OIDC_METADATA_URL`. Algorithm allow-list, identifier claim, request timeout and refresh
  intervals remain single global settings applied to both tenants.
- **One token authenticator and one independent metadata/JWKS resolver and key cache per tenant.**
  Resolvers are never shared between tenants.
- A thin selector implements the unchanged `authenticate({ authorizationHeader, correlationId })` contract.
  It extracts the bearer token, reads the **unverified** `iss` claim **only** to choose which tenant's
  verifier to use, then delegates to that tenant's authenticator. Issuer matching is an exact string
  comparison; wildcard issuers and audiences are not allowed.
- The selected authenticator performs full cryptographic and claim verification (signature, algorithm
  allow-list, issuer, audience, expiry, not-before). Keys are only ever taken from the matching tenant, so a
  token cannot be validated with another tenant's keys.
- A missing or undecodable token, or an **unknown issuer, is rejected with 401**. Failure logging adds an
  `unknown-issuer` safe category; tokens and claims are never logged.
- The authenticated actor's `kind` is derived **only from the tenant that validated the token**, never from
  a token claim. `kind` is used for audit and logging, not for access decisions.
- **Access is decided only by capabilities** resolved through the User Profile Service role lookup using the
  stable identifier from the validated token. Role entries keep the existing `{vesselId}--{roleName}`
  format; the vessel part is ignored, so staff principals use a placeholder (for example
  `admin--Service Manager`). No roles means no capabilities (403). Entra app roles, groups and token claims
  are never used for authorisation.
- **Staff configuration is optional but all-or-none.** With all three `ENTRA_STAFF_*` values unset, staff
  access is disabled and staff tokens are rejected as an unknown issuer. A partially configured staff set
  fails startup, and the same issuer for both kinds fails startup. The user set keeps its existing
  behaviour (optional at the config layer, failing closed at runtime).
- The old `ENTRA_ISSUER`, `ENTRA_AUDIENCE` and `ENTRA_OIDC_METADATA_URL` remain a **deprecated fallback for
  one release**; the new `ENTRA_USER_*` name wins when both are set.
- Controllers, `requireReadAccess` and `requireWriteAccess` are unchanged. The composition root stays
  `src/reference-data/validation/index.js`, and architecture-boundary rules are unchanged.

Alignment with standards: follows DEFRA > GDS > community precedence, Secure by Design and DEFRA security
standards (encrypt traffic, validate every input, fail closed, no secrets in source). Security review:
[workforce-tenant authentication review](../security/workforce-tenant-authentication-review.md).

## Consequences

### Positive

- One deployment, one authorisation model, default-deny preserved.
- No reliance on token claims for privilege; no claim can elevate a user to staff.
- Same configuration model as the other services that validate both tenants, so one staff token works
  across services.
- Per-tenant key isolation prevents cross-tenant token replay.

### Negative / Trade-offs

- More configuration and a second JWKS/OIDC cache (mitigated by the existing bounded, cached resolver
  from ADR 0002).
- Staff capability resolution depends on the User Profile Service and fails closed (503 when unavailable,
  403 when no roles).
- One global identifier-claim setting is shared by both tenants; a per-tenant claim can be added later if
  the workforce tenant needs a different claim.
- Operational: staff enablement needs platform-supplied issuer, audience, metadata URL and a token version
  (v1.0 or v2.0) matching what the portal obtains; forwarded staff tokens must carry an audience this
  service accepts.
- Maintenance: the deprecated variable fallback must be removed after one release.

### Compliance & Governance

- DEFRA software development, security and logging standards; Secure by Design principles.
- None — fully compliant. No governance exception required.
- The workforce-tenant security review must be completed and filed before staff access is enabled in any
  environment.
