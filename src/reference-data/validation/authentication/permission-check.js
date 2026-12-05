import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'

function raiseAuthorisationError(code, message) {
  const error = new Error(message)
  error.code = code
  error.retryable = false
  throw error
}

/**
 * Requires a successful AuthenticationOutcome and returns its actor, or throws the
 * shared service-error model (`unauthorized`). Never returns or logs a raw token.
 */
export function requireAuthenticatedActor(outcome) {
  if (!outcome?.authenticated || !outcome.actor) {
    raiseAuthorisationError(
      SERVICE_ERROR_CODES.UNAUTHORIZED,
      outcome?.failure?.message ?? 'Authentication is required.'
    )
  }
  return outcome.actor
}
