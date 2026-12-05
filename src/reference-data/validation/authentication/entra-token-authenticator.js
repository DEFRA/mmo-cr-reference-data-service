// Standalone Entra External ID access-token authenticator (Step 03). Produces the
// same AuthenticationOutcome contract as the existing `authenticationClient`
// (`createAuthenticationClientContract`), so it is a drop-in replacement for the
// provisional mock at the existing request-security extension point
// (`requireReadAccess`/`requireWriteAccess`) once a later step wires it in.
//
// Not wired into the production composition root in this step; the mock
// authentication client remains the live `authenticationClient`.
import { jwtVerify, errors as joseErrors } from 'jose'

import { createAuthenticationClientContract } from '#/common/contracts/authentication-client.js'
import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'

const BEARER_PREFIX = 'Bearer '
const SAFE_FAILURE_MESSAGE = 'The supplied token is invalid or expired.'

/**
 * Extracts a bearer token from a raw `Authorization` header value. Returns `null`
 * for a missing header, a non-Bearer scheme, or an empty credential — never
 * throws, so callers can fail closed without inspecting header contents further.
 */
export function extractBearerToken(authorizationHeader) {
  if (
    typeof authorizationHeader !== 'string' ||
    !authorizationHeader.startsWith(BEARER_PREFIX)
  ) {
    return null
  }
  const token = authorizationHeader.slice(BEARER_PREFIX.length).trim()
  return token.length > 0 ? token : null
}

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

const CLAIM_FAILURE_REASONS = Object.freeze({
  iss: 'issuer',
  aud: 'audience',
  nbf: 'not-before'
})

function categorizeClaimFailure(error) {
  return CLAIM_FAILURE_REASONS[error.claim] ?? 'claim'
}

// Ordered checks for every other `jose` verification failure type. Order matters:
// `JWSInvalid`/`JWTInvalid` are checked last since they are broad structural
// failures that more specific error types do not subclass.
const FAILURE_REASON_CHECKS = Object.freeze([
  [joseErrors.JOSEAlgNotAllowed, 'algorithm'],
  [joseErrors.JWSSignatureVerificationFailed, 'signature'],
  [joseErrors.JWKSNoMatchingKey, 'unknown-key'],
  [joseErrors.JWKSTimeout, 'metadata-timeout'],
  [joseErrors.JWSInvalid, 'malformed'],
  [joseErrors.JWTInvalid, 'malformed']
])

function categorizeOtherFailure(error) {
  const match = FAILURE_REASON_CHECKS.find(
    ([ErrorType]) => error instanceof ErrorType
  )
  return match ? match[1] : 'validation-failed'
}

// Maps every `jose` verification failure to one safe public outcome. The specific
// reason is only ever surfaced as a short, safe category string (never the raw
// jose error, token, header, or signing material) for the caller's structured
// logs, satisfying "categorize safe failure reasons" without leaking internals.
function categorizeFailure(error) {
  if (error instanceof joseErrors.JWTExpired) {
    return 'expired'
  }
  if (error instanceof joseErrors.JWTClaimValidationFailed) {
    return categorizeClaimFailure(error)
  }
  return categorizeOtherFailure(error)
}

/**
 * @param {Object} options
 * @param {string} options.issuer expected `iss` claim
 * @param {string} options.audience expected `aud` claim
 * @param {string[]} options.allowedAlgorithms approved signing-algorithm allowlist
 * @param {string} options.identifierClaim name of the stable identifier claim
 * @param {{getKeyResolver: Function}} options.metadataResolver see
 *   `createEntraMetadataResolver`
 * @param {Function} [options.onFailure] optional `({ reason, correlationId }) =>
 *   void` hook for structured, safe-category logging by the caller
 */
export function createEntraTokenAuthenticator({
  issuer,
  audience,
  allowedAlgorithms,
  identifierClaim,
  metadataResolver,
  onFailure = () => {}
} = {}) {
  async function authenticate({ authorizationHeader, correlationId } = {}) {
    const token = extractBearerToken(authorizationHeader)
    if (!token) {
      onFailure({ reason: 'missing-token', correlationId })
      return toFailure(correlationId)
    }

    let keyResolver
    try {
      keyResolver = await metadataResolver.getKeyResolver()
    } catch {
      onFailure({ reason: 'metadata-unavailable', correlationId })
      return toFailure(correlationId)
    }

    let verifyResult
    try {
      verifyResult = await jwtVerify(token, keyResolver, {
        issuer,
        audience,
        algorithms: allowedAlgorithms
      })
    } catch (error) {
      onFailure({ reason: categorizeFailure(error), correlationId })
      return toFailure(correlationId)
    }
    const { payload } = verifyResult

    // The stable identifier is read only from the cryptographically validated
    // payload — caller-supplied identity data is never consulted.
    const actorId = payload[identifierClaim]
    if (typeof actorId !== 'string' || actorId.length === 0) {
      onFailure({ reason: 'missing-identifier', correlationId })
      return toFailure(correlationId)
    }

    return {
      authenticated: true,
      // permissions are intentionally empty: role-based authorization is resolved
      // from the User Profile Service (Step 04), never from token claims.
      actor: { actorId, permissions: [] },
      correlationId
    }
  }

  return createAuthenticationClientContract({ authenticate })
}
