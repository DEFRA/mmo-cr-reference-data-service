# Workforce-Tenant Authentication Security Review

Decision record: [ADR 0003](../adr/0003-workforce-tenant-authentication.md). Requirement: Reference Data
Service PRD v2, RD-5 and Appendix B.

This review must be completed, signed off and filed **before staff access is enabled in any environment**.
Until then staff access stays disabled (all three `ENTRA_STAFF_*` values unset).

## Status

| Item                    | Value                                                 |
| ----------------------- | ----------------------------------------------------- |
| Review status           | Not started — checklist created before implementation |
| Implementation evidence | Pending (Step 03 of the Admin UI support plan)        |
| Environments enabled    | None                                                  |

## Checklist

| #   | Check            | Pass criterion                                                                                                                                                                 | Evidence (test / file) | Result  |
| --- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- | ------- |
| 1   | Issuer selection | Tenant picked by exact `iss` match before key selection; unknown issuer → 401; a test proves a staff-tenant token cannot be validated with customer-tenant keys and vice versa | Pending                | Not Run |
| 2   | Claims           | Signature, algorithm allow-list, issuer, audience, expiry and not-before enforced for every tenant                                                                             | Pending                | Not Run |
| 3   | `kind`           | Derived only from the configured tenant; no token claim can elevate a user to staff                                                                                            | Pending                | Not Run |
| 4   | Capabilities     | Staff capabilities only from the User Profile Service lookup; unknown or absent roles → no capabilities → 403                                                                  | Pending                | Not Run |
| 5   | Configuration    | Partial staff set or shared issuer fails startup; no wildcard issuers or audiences; no secret in source or in the committed `.env` examples                                    | Pending                | Not Run |
| 6   | Logging          | Tokens and claims never logged; failures log only the safe outcome category and correlation id                                                                                 | Pending                | Not Run |
| 7   | Forwarded tokens | A token forwarded by another service is validated exactly like a direct call; never decoded for trust, logged, cached or stored                                                | Pending                | Not Run |
| 8   | Tests            | Authorisation matrix, cross-tenant replay, expired token, wrong audience, not-yet-valid token, unknown issuer, staff set disabled                                              | Pending                | Not Run |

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
