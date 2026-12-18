// TEMPORARY, deliberately privileged integration-test mode for the Admin UI.
//
// When active, the staff-only access helpers (`requireWriteAccess` for dataset upload
// and `requireExportAccess` for the vessels CSV export) skip Entra authentication and
// role/capability authorisation entirely. It is never applied to
// `requireReadAccess`, which also serves external users.
//
// Fails closed: it is active only when STAFF_AUTH_BYPASS_ENABLED is true AND the
// configured CDP environment is on the explicit allow-list below. Nothing in the
// request (headers, token, claims, query, payload) can influence the decision.

import { config } from '#/config.js'
import {
  CALLER_KINDS,
  PERMISSIONS
} from '#/common/contracts/authentication-client.js'
import { logWarn } from '#/common/helpers/logging/trace-log.js'

export const STAFF_AUTH_BYPASS_ALLOWED_ENVIRONMENTS = Object.freeze([
  'local',
  'dev'
])

// Fixed technical principal used only for audit/log attribution. It is not an
// authorisation gate and is not derived from any request input.
export const STAFF_AUTH_BYPASS_ACTOR_ID = 'staff-auth-bypass-test-principal'

export function isStaffAuthBypassActive() {
  return (
    config.get('staffAuthBypassEnabled') === true &&
    STAFF_AUTH_BYPASS_ALLOWED_ENVIRONMENTS.includes(
      config.get('cdpEnvironment')
    )
  )
}

/**
 * @param {import('@hapi/hapi').Request} request
 * @param {string} entity log entity of the calling access helper
 * @returns {import('#/common/contracts/authentication-client.js').AuthenticatedActor}
 */
export function createStaffAuthBypassActor(request, entity) {
  logWarn({
    logger: request.logger,
    journey: 'AUTHORIZATION',
    entity,
    fn: 'staffAccessOverride',
    message: 'STAFF-AUTH-BYPASS-ACTIVE',
    data: { correlationId: request.app?.correlationId }
  })
  return {
    actorId: STAFF_AUTH_BYPASS_ACTOR_ID,
    kind: CALLER_KINDS.STAFF,
    permissions: Object.values(PERMISSIONS),
    tokenRoles: []
  }
}
