// Thin tenant selector implementing the same `authenticate({ authorizationHeader,
// correlationId })` contract as a single Entra token authenticator, so
// `requireReadAccess` / `requireWriteAccess` and the controllers are unchanged.
//
// The unverified `iss` claim is read ONLY to pick which configured tenant's
// authenticator verifies the token. All cryptographic and claim verification is then
// performed by that tenant's authenticator, with its own issuer, audience and keys.
// The caller `kind` is stamped from the validating tenant, never from a token claim.
import { decodeJwt } from 'jose'

import { createAuthenticationClientContract } from '#/common/contracts/authentication-client.js'
import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { AUTH_STAGES, extractBearerToken } from './entra-token-authenticator.js'

const SAFE_FAILURE_MESSAGE = 'The supplied token is invalid or expired.'

function toFailure(correlationId) {
  return {
    authenticated: false,
    failure: {
      code: SERVICE_ERROR_CODES.UNAUTHORIZED,
      message: SAFE_FAILURE_MESSAGE
    },
    correlationId
  }
}

// Decodes the payload WITHOUT verifying it. The result must never be trusted for
// anything other than selecting a configured tenant.
function readUnverifiedIssuer(token) {
  try {
    const { iss } = decodeJwt(token)
    return { issuer: typeof iss === 'string' ? iss : null }
  } catch {
    return { malformed: true }
  }
}

/**
 * @param {Object} options
 * @param {Array<{kind: 'user'|'staff', issuer: string, authenticator: {authenticate: Function}}>} options.tenants
 *   configured tenants; each issuer must be unique and is matched exactly
 * @param {Function} [options.onFailure] `({ stage, reason, correlationId }) => void`
 */
export function createTenantTokenAuthenticator({
  tenants = [],
  onFailure = () => {}
} = {}) {
  const tenantsByIssuer = new Map()
  for (const tenant of tenants) {
    if (tenantsByIssuer.has(tenant.issuer)) {
      throw new Error('Each authentication tenant must have a unique issuer.')
    }
    tenantsByIssuer.set(tenant.issuer, tenant)
  }

  function reject(reason, stage, correlationId) {
    onFailure({ stage, reason, correlationId })
    return toFailure(correlationId)
  }

  async function authenticate({ authorizationHeader, correlationId } = {}) {
    const token = extractBearerToken(authorizationHeader)
    if (!token) {
      return reject(
        'missing-token',
        AUTH_STAGES.TOKEN_EXTRACTION,
        correlationId
      )
    }

    const { issuer, malformed } = readUnverifiedIssuer(token)
    if (malformed) {
      return reject('malformed', AUTH_STAGES.TENANT_SELECTION, correlationId)
    }
    const tenant = issuer === null ? undefined : tenantsByIssuer.get(issuer)
    if (!tenant) {
      return reject(
        'unknown-issuer',
        AUTH_STAGES.TENANT_SELECTION,
        correlationId
      )
    }

    const outcome = await tenant.authenticator.authenticate({
      authorizationHeader,
      correlationId
    })
    if (!outcome?.authenticated || !outcome.actor) {
      return outcome
    }
    return { ...outcome, actor: { ...outcome.actor, kind: tenant.kind } }
  }

  return createAuthenticationClientContract({ authenticate })
}
