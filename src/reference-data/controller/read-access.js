// Shared read-authorisation helper reused by every reference-data controller
// (Step 14 manifest controller, Steps 16-20 dataset controllers). Authenticates
// the request's Entra access token, then requires the `reference-data.read`
// capability (granted via a User Profile Service role) for the resulting actor. Never calls the Entra
// metadata endpoint or the User Profile Service directly — always through the
// injected dependencies.

import { requireAuthenticatedActor } from '#/reference-data/validation/index.js'
import { PERMISSIONS } from '#/common/contracts/authentication-client.js'
import { traceHandler } from './trace-handler.js'

const LOG_JOURNEY = 'AUTHORIZATION'
const LOG_ENTITY = 'READ-ACCESS'

/**
 * @typedef {Object} SecurityDependencies
 * @property {{ authenticate: Function }} tokenAuthenticator - as returned by the Validation Module's createEntraTokenAuthenticator
 * @property {{ authorizeRole: Function }} roleAuthorizationService - as returned by the Validation Module's createRoleAuthorizationService
 */

/**
 * Authenticates the request's Entra bearer token and requires the
 * `reference-data.read` capability, throwing the shared
 * `unauthorized`/`forbidden`/`authorization_service_unavailable` service errors on
 * failure.
 * @param {import('@hapi/hapi').Request} request
 * @param {SecurityDependencies} security
 * @returns {Promise<import('#/common/contracts/authentication-client.js').AuthenticatedActor>}
 */
export async function requireReadAccess(
  request,
  { tokenAuthenticator, roleAuthorizationService }
) {
  return traceHandler(
    {
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'requireReadAccess',
      request,
      failureMessage: 'DENIED'
    },
    async () => {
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
        requiredCapability: PERMISSIONS.REFERENCE_DATA_READ,
        correlationId
      })
      return actor
    }
  )
}
