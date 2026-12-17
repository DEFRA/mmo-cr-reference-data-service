// Shared controller-level trace logging: runs one handler/access check, logs SUCCESS
// at debug on completion, or the failure and rethrows the SAME error. Expected 4xx
// service errors (denials, not-found, validation) are logged at warn with only the
// safe service error code; anything else is logged at error through logError (masked).
// An error is logged once only, even when it passes through nested traceHandler calls
// (outer controller and inner access helpers). Never logs request/response content,
// tokens or claims.

import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import {
  HTTP_STATUS,
  getHttpStatusForErrorCode
} from '#/common/domain/http-status.js'
import {
  logDebug,
  logError,
  logWarn
} from '#/common/helpers/logging/trace-log.js'

const KNOWN_CODES = new Set(Object.values(SERVICE_ERROR_CODES))
const alreadyLogged = new WeakSet()

function isExpectedClientError(error) {
  const code = error?.code
  return (
    typeof code === 'string' &&
    KNOWN_CODES.has(code) &&
    getHttpStatusForErrorCode(code) < HTTP_STATUS.INTERNAL_SERVER_ERROR
  )
}

function logFailure(entry, error) {
  if (error !== null && typeof error === 'object') {
    if (alreadyLogged.has(error)) {
      return
    }
    alreadyLogged.add(error)
  }
  if (isExpectedClientError(error)) {
    logWarn({ ...entry, data: { errorCode: error.code } })
  } else {
    logError({ ...entry, error })
  }
}

/**
 * @param {{ journey: string, entity: string, fn: string, request: object, failureMessage?: string }} context
 * @param {() => Promise<*>|*} run
 */
export async function traceHandler(
  { journey, entity, fn, request, failureMessage = 'FAILURE' },
  run
) {
  const logger = request?.logger
  try {
    const result = await run()
    logDebug({ journey, entity, fn, message: 'SUCCESS', logger })
    return result
  } catch (error) {
    logFailure({ journey, entity, fn, message: failureMessage, logger }, error)
    throw error
  }
}
