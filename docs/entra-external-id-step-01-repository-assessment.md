# Entra External ID / User Profile Service — Step 01 Repository Assessment

Date: 2026-11-18

Scope: [design/enable-entra/github-prompts/step-01-inspect-repository-and-resolve-contracts.prompt.md](../design/enable-entra/github-prompts/step-01-inspect-repository-and-resolve-contracts.prompt.md),
driven by [the PRD](../design/enable-entra/requirements/reference-data-service-entra-external-id-prd.md).
Read-only inspection; no production code was changed in this step.

## 1. Current authentication/authorization integration points

- **Composition root:** `src/reference-data/validation/index.js` always wires
  `createHttpAuthenticationClient` in production. There is no in-repo runtime mock
  fallback today — `createTestAuthenticationClient`
  (`src/reference-data/validation/authentication/test-authentication-client.js`) is only
  ever selected by test fixtures, never by production code.
- **The "mock" is an external HTTP dependency, not an in-repo stub:**
  `src/reference-data/validation/authentication/http-authentication-client.js` calls an
  external `AUTHENTICATION_SERVICE_URL` + `/validate` endpoint with a bearer token and
  expects `{ actorId, permissions[] }` back. Its own docstring states no real
  Authentication Service contract has ever been confirmed. This is the dependency the
  PRD requires removing/replacing with Entra token validation + User Profile Service
  role retrieval.
- **Two shared enforcement helpers — the only two places request-level auth happens:**
  - `src/reference-data/controller/read-access.js` → `requireReadAccess(request, authenticationClient)`:
    extracts the bearer token, calls `authenticationClient.authenticate()`, then
    `requireAuthenticatedActor()` + `requireReadPermission()`.
  - `src/reference-data/controller/write-access.js` → `requireWriteAccess(request, authenticationClient)`:
    identical shape, requiring `requireWritePermission()` instead.
  - Both delegate to `src/reference-data/validation/authentication/permission-check.js`
    (`requireAuthenticatedActor`, `requirePermission`, `requireReadPermission`,
    `requireWritePermission`, `authorize()`) and the permission constants in
    `src/common/contracts/authentication-client.js`
    (`PERMISSIONS.REFERENCE_DATA_READ` / `REFERENCE_DATA_WRITE`).
  - These two call sites are the natural insertion points for Entra token validation and
    User Profile Service role-based authorization — no route/controller currently
    performs auth inline.
- **Current permission model is not the PRD's future role model.** Today's
  `reference-data.read` / `reference-data.write` permissions come from the mock
  Authentication Service's response. The PRD's role model (`data-admin` and other
  User Profile Service role identifiers) is a different, externally-sourced concept;
  mapping one onto the other is an implementation decision for later steps, not
  something resolvable from this repository alone.

## 2. Endpoint inventory and current protection

All routes are registered in `src/plugins/router.js`.

| Method | Path                                                    | Handler module                                                        | Current protection                                            | Dataset capability                                               |
| ------ | ------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| GET    | `/health`                                               | `src/routes/health.js`                                                | None (liveness only)                                          | n/a                                                              |
| GET    | `/health/ready`                                         | `src/routes/readiness.js`                                             | None (503 when not ready)                                     | n/a                                                              |
| GET    | `/health/dependencies`                                  | `src/routes/dependency-status.js`                                     | None (diagnostic only; no raw dependency errors/URLs exposed) | n/a                                                              |
| GET    | `/openapi.json`                                         | `src/routes/openapi.js`                                               | None (published static doc)                                   | n/a                                                              |
| GET    | `/openapi.yaml`                                         | `src/routes/openapi.js`                                               | None (published static doc)                                   | n/a                                                              |
| GET    | `/api/v1/reference-data/manifest`                       | `manifest-controller.js`                                              | `requireReadAccess`                                           | n/a                                                              |
| GET    | `/api/v1/reference-data/vessels`(`/{id}`)               | `vessels.js` → `collection-route-controller.js`                       | `requireReadAccess`                                           | queryable, uploadable                                            |
| GET    | `/api/v1/reference-data/gears`(`/{id}`)                 | `gears.js` → `collection-route-controller.js`                         | `requireReadAccess`                                           | queryable, uploadable                                            |
| GET    | `/api/v1/reference-data/ports`(`/{id}`)                 | `ports.js` → `collection-route-controller.js`                         | `requireReadAccess`                                           | queryable, uploadable                                            |
| GET    | `/api/v1/reference-data/species`(`/{id}`)               | `species.js` → `collection-route-controller.js`                       | `requireReadAccess`                                           | queryable, uploadable                                            |
| GET    | `/api/v1/reference-data/map/land`                       | `map-land.js` → `geojson-collection-route-controller.js`              | `requireReadAccess`                                           | queryable, uploadable (GeoJSON)                                  |
| GET    | `/api/v1/reference-data/map/statistical-areas`(`/{id}`) | `map-statistical-areas.js` → `geojson-collection-route-controller.js` | `requireReadAccess`                                           | queryable, uploadable (GeoJSON)                                  |
| GET    | `/api/v1/reference-data/map/ports`                      | `map-ports.js` → `map-ports-controller.js`                            | `requireReadAccess`                                           | queryable, derived (not uploadable)                              |
| PUT    | `/api/v1/reference-data/{dataset}`                      | `upload-validation-controller.js` (not yet viewed in detail)          | `requireWriteAccess`                                          | master-file upload — **the PRD's `data-admin`-restricted route** |

Every currently-queryable/uploadable dataset route is already behind one of the two
shared helpers — there is no unprotected data route today. The single upload route
(`PUT /api/v1/reference-data/{dataset}`) is the only route requiring the future
`data-admin` role; its uploadable datasets are `vessels`, `gears`, `ports`, `species`,
`map-land`, `map-statistical-areas` (per `src/common/domain/datasets.js`; `map-ports` is
derived/read-only and not uploadable).

**Public/operational endpoints that must remain unauthenticated (resolves PRD OD-012
from repository evidence):** `/health`, `/health/ready`, `/health/dependencies`,
`/openapi.json`, `/openapi.yaml`. No security review has been requested to change this
in this step.

## 3. Dependency and facility gaps (resolves PRD OD-010 from repository evidence)

- **No JWT/JWKS/OIDC library is present** in `package.json` dependencies today. Adding
  one (e.g. a minimal, maintained library such as `jose`) will be a flagged,
  approval-required addition in a later step per the plan's minimum-change rules —
  not assumed here.
- **No existing User Profile Service client or contract exists anywhere in this
  repository.** A repo-wide search for "user profile" style naming found nothing. This
  confirms PRD OD-009 (existing User Profile Service response contracts) and OD-005
  (service identifier used by the role-definition endpoint) cannot be resolved from
  this codebase and require the external confirmation the PRD already flags as
  blocking.
- **No generic/local TTL cache facility exists.** `src/common/helpers/api/cache-control.js`
  only defines HTTP `Cache-Control` header constants for responses, not a request-time
  lookup cache. Any user-role / role-definition caching introduced later will need a
  small, bounded, in-process cache built for that purpose (not a new distributed-cache
  dependency), consistent with "add only the local caching needed" (PRD §5).
- **Reusable facilities confirmed present and suitable for reuse (no new dependency
  needed for these):**
  - Outbound HTTP pattern: `fetch` with `AbortController`-based timeout and bounded
    retry, exactly as implemented in `http-authentication-client.js`.
  - Config: convict schema in `src/config.js`, `strict` validation, documented in
    `README.md`'s environment-variable table.
  - Errors: `src/common/domain/errors.js` (`SERVICE_ERROR_CODES`, including
    `UNAUTHORIZED`, `FORBIDDEN`, `AUTHENTICATION_SERVICE_UNAVAILABLE`) and
    `src/plugins/error-response.js` (`mapErrorToResponse`) already produce the
    401/403/503 envelope shapes the PRD requires — no new error-handling architecture
    is needed.
  - Logging/metrics/audit: `request.logger`/`server.logger` (pino), bounded
    `METRIC_NAMES` dimension allowlist in `src/common/helpers/observability/metrics.js`,
    and the existing `@defra/cdp-auditing` wiring are all reusable for the new
    authentication/authorization events the PRD requires visibility for.

## 4. Existing test coverage relevant to characterization

Dedicated unit tests already exist for the two auth helpers and both authentication
client implementations (`read-access.test.js`, `write-access.test.js` equivalents,
`permission-check.test.js`, `http-authentication-client.test.js`,
`test-authentication-client.test.js`), plus `server.inject`-based route tests for every
dataset route and the upload-validation controller. These give a baseline to extend
with Entra/User Profile Service characterization tests in Step 02, rather than needing
new scaffolding from zero.

## 5. Blocking decisions — status after this step

Per the PRD's Open Decision Register (§24), the following remain genuinely
unresolvable from this repository and require the external owners the PRD names
(Entra service owner / User Profile Service team):

OD-001 (Entra issuer), OD-002 (API audience), OD-003 (OIDC metadata location),
OD-004 (stable Entra identifier claim), OD-005 (Reference Data Service identifier for
role-definition lookups), OD-006 (exact `data-admin` spelling), OD-007 (role
case-sensitivity), OD-008 (authorization rules for non-upload endpoints),
OD-009 (existing User Profile Service response contracts), OD-011 (cache lifetimes —
non-blocking, can default to a conservative value pending security review).

Resolved from repository evidence in this step:

- **OD-010** (existing JWT/OIDC capability): none exists; a new minimal dependency will
  be required and must be proposed for approval before Step 03.
- **OD-012** (operational endpoints that must stay unauthenticated): confirmed list in
  §2 above.

No new blocking decisions were discovered beyond those the PRD already registers.

## 6. Conclusion / scope confirmation

This step was read-only and documentation-only: no `src/` file was modified, no
dependency was added, and no configuration changed. The two existing enforcement
points (`requireReadAccess`, `requireWriteAccess`) are confirmed as the correct, sole
insertion points for Entra/User Profile Service logic in later steps, consistent with
the PRD's "do not refactor unrelated code" and "do not implement cryptography
manually" constraints.
