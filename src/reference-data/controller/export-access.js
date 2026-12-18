// Export-authorisation helper alongside read-access.js and write-access.js. Requires
// the dedicated `reference-data.export` capability; `reference-data.read` alone is
// never sufficient. Dependencies are always injected.

import { requireAuthenticatedActor } from '#/reference-data/validation/index.js'
import { PERMISSIONS } from '#/common/contracts/authentication-client.js'
import { traceHandler } from './trace-handler.js'
import {
  createStaffAuthBypassActor,
  isStaffAuthBypassActive
} from './staff-auth-bypass.js'

const LOG_JOURNEY = 'AUTHORIZATION'
const LOG_ENTITY = 'EXPORT-ACCESS'

/**
 * Authenticates the request's Entra bearer token and requires the
 * `reference-data.export` capability, throwing the shared
 * `unauthorized`/`forbidden`/`authorization_service_unavailable` service errors on
 * failure.
 * @param {import('@hapi/hapi').Request} request
 * @param {import('./read-access.js').SecurityDependencies} security
 * @returns {Promise<import('#/common/contracts/authentication-client.js').AuthenticatedActor>}
 */
export async function requireExportAccess(
  request,
  { tokenAuthenticator, roleAuthorizationService }
) {
  return traceHandler(
    {
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'requireExportAccess',
      request,
      failureMessage: 'DENIED'
    },
    async () => {
      // Temporary staff-only integration bypass (see staff-auth-bypass.js).
      if (isStaffAuthBypassActive()) {
        return createStaffAuthBypassActor(request, LOG_ENTITY)
      }
      const correlationId = request.app.correlationId
      const outcome = await tokenAuthenticator.authenticate({
        authorizationHeader: request.headers.authorization,
        correlationId
      })
      const actor = requireAuthenticatedActor(outcome)
      await roleAuthorizationService.authorizeRole({
        actorId: actor.actorId,
        actorKind: actor.kind,
        tokenRoles: actor.tokenRoles,
        requiredCapability: PERMISSIONS.REFERENCE_DATA_EXPORT,
        correlationId
      })
      return actor
    }
  )
}
