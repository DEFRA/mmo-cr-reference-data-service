// Infrastructure-independent interface owned by the future Validation Module for
// Authentication Service integration. No HTTP-client types or raw bearer tokens are exposed here.

export const PERMISSIONS = Object.freeze({
  REFERENCE_DATA_READ: 'reference-data.read',
  REFERENCE_DATA_UPLOAD: 'reference-data.upload',
  REFERENCE_DATA_EXPORT: 'reference-data.export'
})

// Derived only from the trusted tenant that validated the token, never from a token
// claim; used for audit and logging, not for access decisions.
export const CALLER_KINDS = Object.freeze({
  USER: 'user',
  STAFF: 'staff'
})

/**
 * @typedef {Object} AuthenticatedActor
 * @property {string} actorId
 * @property {string[]} permissions one or more PERMISSIONS values
 * @property {'user'|'staff'} [kind] set by the tenant authenticator selector
 *
 * @typedef {Object} AuthenticationFailure
 * @property {string} code
 * @property {string} message safe public message
 *
 * @typedef {Object} AuthenticationOutcome
 * @property {boolean} authenticated
 * @property {AuthenticatedActor} [actor]
 * @property {AuthenticationFailure} [failure]
 * @property {string} [correlationId]
 *
 * @typedef {Object} AuthorisationOutcome
 * @property {boolean} authorised
 * @property {string} [correlationId]
 */

function notImplemented(methodName) {
  return () => {
    throw new Error(`authenticationClient.${methodName} is not implemented`)
  }
}

/**
 * @param {Object} [overrides] test-double or adapter implementations for individual methods
 */
export function createAuthenticationClientContract(overrides = {}) {
  return {
    authenticate: notImplemented('authenticate'),
    authorize: notImplemented('authorize'),
    ...overrides
  }
}
