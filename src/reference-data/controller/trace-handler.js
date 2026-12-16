// Shared controller-level trace logging: runs one handler/access check, logs SUCCESS
// at debug on completion, or the failure (warn, with only the safe service error code)
// and rethrows the SAME error. Never logs request/response content, tokens or claims.

import { logDebug, logWarn } from '#/common/helpers/logging/trace-log.js'

/**
 * @param {{ journey: string, entity: string, fn: string, request: object, failureMessage?: string }} context
 * @param {() => Promise<*>|*} run
 */
export async function traceHandler(
  { journey, entity, fn, request, failureMessage = 'FAILURE' },
  run
) {
  try {
    const result = await run()
    logDebug({
      journey,
      entity,
      fn,
      message: 'SUCCESS',
      logger: request.logger
    })
    return result
  } catch (error) {
    logWarn({
      journey,
      entity,
      fn,
      message: failureMessage,
      data: { errorCode: error.code },
      logger: request.logger
    })
    throw error
  }
}
