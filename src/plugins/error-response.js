import { createLogger } from '#/common/helpers/logging/logger.js'
import { mapErrorToResponse } from '#/common/helpers/api/map-error-to-response.js'
import {
  formatLogMessage,
  toSafeError
} from '#/common/helpers/logging/trace-log.js'

const logger = createLogger()
const SERVER_ERROR_THRESHOLD = 500
const LOG_JOURNEY = 'API-ERROR-HANDLING'
const LOG_ENTITY = 'RESPONSE'

/**
 * Converts every error reaching the API boundary into the standard error
 * envelope before the response is sent. Registered before the correlation
 * plugin so the correlation header still applies to the final, safe response
 * (this handler intentionally does not call `.takeover()`, which would skip
 * later onPreResponse extensions).
 */
export const errorResponse = {
  plugin: {
    name: 'error-response',
    register: (server) => {
      server.ext('onPreResponse', (request, h) => {
        const response = request.response
        if (!response.isBoom) {
          return h.continue
        }

        const correlationId = request.app.correlationId
        const { statusCode, envelope } = mapErrorToResponse(response, {
          correlationId
        })

        if (statusCode >= SERVER_ERROR_THRESHOLD) {
          logger.error(
            { err: toSafeError(response), correlationId },
            formatLogMessage({
              journey: LOG_JOURNEY,
              entity: LOG_ENTITY,
              fn: 'onPreResponse',
              message: 'FAILURE',
              data: { statusCode }
            })
          )
        } else {
          logger.warn(
            { code: envelope.error.code, correlationId },
            formatLogMessage({
              journey: LOG_JOURNEY,
              entity: LOG_ENTITY,
              fn: 'onPreResponse',
              message: 'REJECTED',
              data: { statusCode, code: envelope.error.code }
            })
          )
        }

        return h.response(envelope).code(statusCode)
      })
    }
  }
}
