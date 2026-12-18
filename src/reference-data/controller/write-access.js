// Shared write-authorisation helper reused by the upload-validation controller
// (Step 21) and the atomic-replacement path it drives (Step 22). Mirrors
// `read-access.js` exactly, requiring the `reference-data.upload`
// capability instead of `reference-data.read`. Never calls the Entra metadata endpoint
// or the User Profile Service directly — always through the injected
// dependencies.

import { requireAuthenticatedActor } from '#/reference-data/validation/index.js'
import { PERMISSIONS } from '#/common/contracts/authentication-client.js'
import { traceHandler } from './trace-handler.js'
import {
  createStaffAuthBypassActor,
  isStaffAuthBypassActive
} from './staff-auth-bypass.js'

const LOG_JOURNEY = 'AUTHORIZATION'
const LOG_ENTITY = 'WRITE-ACCESS'

/**
 * Authenticates the request's Entra bearer token and requires the
 * `reference-data.upload` capability, throwing the shared
 * `unauthorized`/`forbidden`/`authorization_service_unavailable` service errors on
 * failure.
 * @param {import('@hapi/hapi').Request} request
 * @param {import('./read-access.js').SecurityDependencies} security
 * @returns {Promise<import('#/common/contracts/authentication-client.js').AuthenticatedActor>}
 */
export async function requireWriteAccess(
  request,
  { tokenAuthenticator, roleAuthorizationService }
) {
  return traceHandler(
    {
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'requireWriteAccess',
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
        requiredCapability: PERMISSIONS.REFERENCE_DATA_UPLOAD,
        correlationId
      })
      return actor
    }
  )
}
