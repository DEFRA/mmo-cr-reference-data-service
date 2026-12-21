// TEMPORARY, HIGH RISK integration-test mode for the Admin UI.
//
// When active, the staff tenant authenticator decodes the bearer token WITHOUT
// verifying it and takes the staff roles from it (see entra-token-authenticator.js).
// The existing role authorisation still applies to those roles. The external-user
// tenant is never affected.
//
// Fails closed: active only when STAFF_AUTH_BYPASS_ENABLED is true AND the
// configured CDP environment is on the explicit allow-list below. Nothing in the
// request (headers, token, claims, query, payload) can influence the decision.

import { config } from '#/config.js'

export const STAFF_AUTH_BYPASS_ALLOWED_ENVIRONMENTS = Object.freeze([
  'local',
  'dev'
])

// Used for audit/log attribution only when the unverified token carries no
// usable identifier claim. It is not an authorisation input.
export const STAFF_AUTH_BYPASS_FALLBACK_ACTOR_ID =
  'staff-auth-bypass-unverified-actor'

export function isStaffAuthBypassActive() {
  return (
    config.get('staffAuthBypassEnabled') === true &&
    STAFF_AUTH_BYPASS_ALLOWED_ENVIRONMENTS.includes(
      config.get('cdpEnvironment')
    )
  )
}
