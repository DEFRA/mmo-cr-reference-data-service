import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { LOG_EVENTS } from '#/common/domain/log-events.js'
import { AUDIT_OUTCOMES } from '#/common/helpers/observability/audit.js'

// Classifies a thrown replaceCollection() error into its safe log/audit outcome.
export function classifyReplacementFailure(cause) {
  if (cause.partialFailure) {
    return {
      outcome: AUDIT_OUTCOMES.PARTIAL_FAILURE,
      event: LOG_EVENTS.COLLECTION_REPLACEMENT_PARTIAL_FAILURE,
      level: 'error'
    }
  }

  const isConflict =
    cause.code === SERVICE_ERROR_CODES.COLLECTION_VERSION_EXISTS ||
    cause.code === SERVICE_ERROR_CODES.COLLECTION_MODIFIED
  if (isConflict) {
    return {
      outcome: AUDIT_OUTCOMES.CONFLICT,
      event: LOG_EVENTS.COLLECTION_REPLACEMENT_CONFLICTED,
      level: 'warn'
    }
  }

  return {
    outcome: AUDIT_OUTCOMES.FAILURE,
    event: LOG_EVENTS.COLLECTION_REPLACEMENT_FAILED,
    level: 'warn'
  }
}
