# Workforce-Tenant Authentication Security Review

Decision record: [ADR 0003](../adr/0003-workforce-tenant-authentication.md). Requirement: Reference Data
Service PRD v2, RD-5 and Appendix B.

This review must be completed, signed off and filed **before staff access is enabled in any environment**.
Until then staff access stays disabled (all three `ENTRA_STAFF_*` values unset).

## Status

| Item                    | Value                                                                        |
| ----------------------- | ---------------------------------------------------------------------------- |
| Review status           | Implementation evidence recorded; **sign-off pending**                       |
| Implementation evidence | Automated tests listed below (all pass in `npm test` and `npm run test:e2e`) |
| Environments enabled    | None                                                                         |

## Checklist

| #   | Check            | Pass criterion                                                                                                                                                                 | Evidence (test / file)                                                                                                                                                                                     | Result |
| --- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1   | Issuer selection | Tenant picked by exact `iss` match before key selection; unknown issuer → 401; a test proves a staff-tenant token cannot be validated with customer-tenant keys and vice versa | `tenant-token-authenticator.test.js` (cross-tenant and unknown-issuer negatives, exact-match issuer); `reference-data-service.e2e.test.js` (staff wrong audience → 401)                                    | Passed |
| 2   | Claims           | Signature, algorithm allow-list, issuer, audience, expiry and not-before enforced for every tenant                                                                             | `tenant-token-authenticator.test.js` (expired, not-yet-valid, wrong audience, wrong key, disallowed algorithm); `entra-token-authenticator.test.js`                                                        | Passed |
| 3   | `kind`           | Derived only from the configured tenant; no token claim can elevate a user to staff                                                                                            | `tenant-token-authenticator.test.js` ("never takes the caller kind from a token claim"); `read-access.test.js`                                                                                             | Passed |
| 4   | Capabilities     | Staff capabilities only from the User Profile Service lookup; unknown or absent roles → no capabilities → 403                                                                  | `role-authorization-service.test.js`; `read-access.test.js`, `export-access.test.js` (staff without role → 403); e2e staff matrix                                                                          | Passed |
| 5   | Configuration    | Partial staff set or shared issuer fails startup; no wildcard issuers or audiences; no secret in source or in the committed `.env` examples                                    | `config.test.js` (workforce tenant: partial set, shared issuer, invalid URL fail startup); issuers are compared exactly (no wildcards); `.env.sample` carries empty staff values and no secrets            | Passed |
| 6   | Logging          | Tokens and claims never logged; failures log only the safe outcome category and correlation id                                                                                 | `tenant-token-authenticator.test.js` ("never reports the token or its claims"); e2e asserts captured logs contain no staff token                                                                           | Passed |
| 7   | Forwarded tokens | A token forwarded by another service is validated exactly like a direct call; never decoded for trust, logged, cached or stored                                                | Forwarded tokens take the same validation path as direct ones (`tenant-token-authenticator.test.js`, e2e wrong-audience case); the service never caches or stores tokens (logs asserted token-free in e2e) | Passed |
| 8   | Tests            | Authorisation matrix, cross-tenant replay, expired token, wrong audience, not-yet-valid token, unknown issuer, staff set disabled                                              | `tenant-token-authenticator.test.js`, `read-access.test.js`, `export-access.test.js`, e2e staff/export matrix, `validation/index.test.js` (staff disabled)                                                 | Passed |

Result values: `Passed`, `Failed`, `Skipped`, `Blocked`, `Not Run`.

## External prerequisites (platform team, not code)

Staff access cannot be enabled until the platform team supplies the following (PRD FR-5.7, Q-7 to Q-10):

- workforce-tenant audience, issuer string (matching the token version the portal obtains) and OIDC metadata URL
- tokens carrying the stable identifier claim named by `ENTRA_USER_ID_CLAIM`, resolvable by the User Profile Service
- an audience arrangement for staff tokens forwarded by the Catch Recording Service
- staff roles assigned in the User Profile Service with `reference-data.read` (all staff roles) and
  `reference-data.export` (export roles only)

## Sign-off

Sign-off is recorded here by the named people only. Do not complete these fields on their behalf.

| Role              | Name      | Date      | Decision  | Notes |
| ----------------- | --------- | --------- | --------- | ----- |
| Security reviewer | _pending_ | _pending_ | _pending_ |       |
| Product owner     | _pending_ | _pending_ | _pending_ |       |
