// Standalone Entra External ID access-token authenticator (Step 03). Produces the
// same AuthenticationOutcome contract as the existing `authenticationClient`
// (`createAuthenticationClientContract`), so it is a drop-in replacement for the
// provisional mock at the existing request-security extension point
// (`requireReadAccess`/`requireWriteAccess`) once a later step wires it in.
//
// Not wired into the production composition root in this step; the mock
// authentication client remains the live `authenticationClient`.
import { decodeJwt, jwtVerify, errors as joseErrors } from 'jose'

import { createAuthenticationClientContract } from '#/common/contracts/authentication-client.js'
import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { STAFF_AUTH_BYPASS_FALLBACK_ACTOR_ID } from './staff-auth-bypass.js'

const BEARER_PREFIX = 'Bearer '

// Ordered stages of Entra token authentication, reported to the onSuccess /
// onFailure hooks so every step's outcome can be logged.
export const AUTH_STAGES = Object.freeze({
  TOKEN_EXTRACTION: 'token-extraction',
  TENANT_SELECTION: 'tenant-selection',
  METADATA_RESOLUTION: 'metadata-resolution',
  TOKEN_VERIFICATION: 'token-verification',
  IDENTIFIER_CLAIM: 'identifier-claim',
  ROLES_CLAIM: 'roles-claim',
  UNVERIFIED_STAFF_BYPASS: 'unverified-staff-bypass'
})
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
  [joseErrors.JWKSInvalid, 'jwks-invalid'],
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

// Parses the roles claim into the usable role names (non-empty strings). A claim
// that is absent or not an array yields no roles (grants nothing) and a safe
// `reason`; `discarded` counts entries dropped from an otherwise valid array.
function extractTokenRoles(claimValue) {
  if (claimValue === undefined || claimValue === null) {
    return { roles: [], discarded: 0, reason: 'missing-claim' }
  }
  if (!Array.isArray(claimValue)) {
    return { roles: [], discarded: 0, reason: 'invalid-claim-type' }
  }
  const roles = claimValue.filter(
    (role) => typeof role === 'string' && role.length > 0
  )
  return { roles, discarded: claimValue.length - roles.length, reason: null }
}

// Extracts the roles claim and reports the outcome through the stage hooks. Only
// counts and a safe category are reported, never role values.
function readTokenRoles({ claimValue, onSuccess, onFailure, correlationId }) {
  const { roles, discarded, reason } = extractTokenRoles(claimValue)
  if (reason) {
    onFailure({ stage: AUTH_STAGES.ROLES_CLAIM, reason, correlationId })
  } else if (discarded > 0) {
    onFailure({
      stage: AUTH_STAGES.ROLES_CLAIM,
      reason: 'entries-discarded',
      roleCount: roles.length,
      discardedCount: discarded,
      correlationId
    })
  } else {
    onSuccess({
      stage: AUTH_STAGES.ROLES_CLAIM,
      roleCount: roles.length,
      correlationId
    })
  }
  return roles
}

/**
 * @param {Object} options
 * @param {string} options.issuer expected `iss` claim
 * @param {string} options.audience expected `aud` claim
 * @param {string[]} options.allowedAlgorithms approved signing-algorithm allowlist
 * @param {string} options.identifierClaim name of the stable identifier claim
 * @param {string|null} [options.rolesClaim] name of the token claim carrying the
 *   caller's roles. Set for the staff (admin) tenant only; when unset, no roles are
 *   read from the token.
 * @param {{getKeyResolver: Function}} options.metadataResolver see
 *   `createEntraMetadataResolver`
 * @param {() => boolean} [options.isUnverifiedBypassActive] TEMPORARY. Only honoured
 *   when `rolesClaim` is set (staff tenant). When it returns true, the token is
 *   decoded but NOT verified (no signature, `exp`, `iss`, `aud` or metadata checks)
 *   and its roles are used as-is. Must never be true in production.
 * @param {Function} [options.onFailure] optional `({ stage, reason, detail?,
 *   correlationId }) => void` hook for structured, safe-category logging of a
 *   failed authentication stage by the caller
 * @param {Function} [options.onSuccess] optional `({ stage, correlationId }) =>
 *   void` hook invoked as each authentication stage completes successfully
 */
export function createEntraTokenAuthenticator({
  issuer,
  audience,
  allowedAlgorithms,
  identifierClaim,
  rolesClaim = null,
  metadataResolver,
  isUnverifiedBypassActive = () => false,
  onFailure = () => {},
  onSuccess = () => {}
} = {}) {
  const settings = {
    issuer,
    audience,
    allowedAlgorithms,
    identifierClaim,
    rolesClaim,
    metadataResolver,
    isUnverifiedBypassActive,
    onFailure,
    onSuccess
  }
  return createAuthenticationClientContract({
    authenticate: (request) => authenticateToken(settings, request)
  })
}

// Resolves signing keys and cryptographically verifies the token. Returns the
// validated payload, or null after reporting the failed stage.
async function verifyToken(settings, token, correlationId) {
  const { metadataResolver, issuer, audience, allowedAlgorithms } = settings
  const { onFailure, onSuccess } = settings

  let keyResolver
  try {
    keyResolver = await metadataResolver.getKeyResolver()
  } catch (error) {
    onFailure({
      stage: AUTH_STAGES.METADATA_RESOLUTION,
      reason: 'metadata-unavailable',
      detail: error?.detail,
      correlationId
    })
    return null
  }
  onSuccess({ stage: AUTH_STAGES.METADATA_RESOLUTION, correlationId })

  let verifyResult
  try {
    verifyResult = await jwtVerify(token, keyResolver, {
      issuer,
      audience,
      algorithms: allowedAlgorithms
    })
  } catch (error) {
    onFailure({
      stage: AUTH_STAGES.TOKEN_VERIFICATION,
      reason: categorizeFailure(error),
      correlationId
    })
    return null
  }
  onSuccess({ stage: AUTH_STAGES.TOKEN_VERIFICATION, correlationId })
  return verifyResult.payload
}

// TEMPORARY staff-only integration mode: decodes the token without trusting or
// verifying it. The roles claim is mandatory; nothing else in the token is checked.
// The result is forgeable by design and is only reachable when the bypass is active.
function authenticateUnverifiedStaffToken(settings, token, correlationId) {
  const { identifierClaim, rolesClaim, onFailure, onSuccess } = settings
  const stage = AUTH_STAGES.UNVERIFIED_STAFF_BYPASS

  let payload
  try {
    payload = decodeJwt(token)
  } catch {
    onFailure({ stage, reason: 'malformed', correlationId })
    return toFailure(correlationId)
  }

  const { roles, reason } = extractTokenRoles(payload[rolesClaim])
  if (reason || roles.length === 0) {
    onFailure({
      stage: AUTH_STAGES.ROLES_CLAIM,
      reason: reason ?? 'empty-roles',
      correlationId
    })
    return toFailure(correlationId)
  }
  onSuccess({ stage, roleCount: roles.length, correlationId })

  const identifier = payload[identifierClaim]
  const actorId =
    typeof identifier === 'string' && identifier.length > 0
      ? identifier
      : STAFF_AUTH_BYPASS_FALLBACK_ACTOR_ID
  return {
    authenticated: true,
    actor: { actorId, permissions: [], tokenRoles: roles },
    correlationId
  }
}

async function authenticateToken(
  settings,
  { authorizationHeader, correlationId } = {}
) {
  const { identifierClaim, rolesClaim, onFailure, onSuccess } = settings

  const token = extractBearerToken(authorizationHeader)
  if (!token) {
    onFailure({
      stage: AUTH_STAGES.TOKEN_EXTRACTION,
      reason: 'missing-token',
      correlationId
    })
    return toFailure(correlationId)
  }
  onSuccess({ stage: AUTH_STAGES.TOKEN_EXTRACTION, correlationId })

  if (rolesClaim && settings.isUnverifiedBypassActive()) {
    return authenticateUnverifiedStaffToken(settings, token, correlationId)
  }

  const payload = await verifyToken(settings, token, correlationId)
  if (!payload) {
    return toFailure(correlationId)
  }

  // The stable identifier is read only from the cryptographically validated
  // payload — caller-supplied identity data is never consulted.
  const actorId = payload[identifierClaim]
  if (typeof actorId !== 'string' || actorId.length === 0) {
    onFailure({
      stage: AUTH_STAGES.IDENTIFIER_CLAIM,
      reason: 'missing-identifier',
      correlationId
    })
    return toFailure(correlationId)
  }
  onSuccess({ stage: AUTH_STAGES.IDENTIFIER_CLAIM, correlationId })

  // permissions are intentionally empty: capabilities are always derived from the
  // role-definitions catalogue. Roles are only read from the token when this
  // authenticator is configured with a `rolesClaim` (staff tenant only); every
  // other tenant resolves roles from the User Profile Service.
  const actor = { actorId, permissions: [] }
  if (rolesClaim) {
    actor.tokenRoles = readTokenRoles({
      claimValue: payload[rolesClaim],
      onSuccess,
      onFailure,
      correlationId
    })
  }

  return { authenticated: true, actor, correlationId }
}
