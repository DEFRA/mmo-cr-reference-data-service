// Shared write-authorisation helper reused by the upload-validation controller
// (Step 21) and the atomic-replacement path it drives (Step 22). Mirrors
// `read-access.js` exactly, requiring the exact `data-admin` User Profile Service
// role instead of `reference-data.read`. Never calls the Entra metadata endpoint
// or the User Profile Service directly — always through the injected
// dependencies.

import { requireAuthenticatedActor } from '#/reference-data/validation/index.js'

const DATA_ADMIN_ROLE_ID = 'data-admin'

/**
 * Authenticates the request's Entra bearer token and requires the exact
 * `data-admin` User Profile Service role, throwing the shared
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
  const correlationId = request.app.correlationId
  const outcome = await tokenAuthenticator.authenticate({
    authorizationHeader: request.headers.authorization,
    correlationId
  })
  const actor = requireAuthenticatedActor(outcome)
  await roleAuthorizationService.authorizeRole({
    actorId: actor.actorId,
    requiredRoleId: DATA_ADMIN_ROLE_ID,
    correlationId
  })
  return actor
}
