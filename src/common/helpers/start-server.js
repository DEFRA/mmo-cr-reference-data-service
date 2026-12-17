import { config } from '#/config.js'

import { createServer } from '#/server.js'
import { startCacheRefreshLifecycle } from '#/reference-data/cache-refresh/index.js'
import { logError, logInfo } from '#/common/helpers/logging/trace-log.js'

const LOG_JOURNEY = 'SERVICE-LIFECYCLE'
const LOG_ENTITY = 'SERVER'
const FAILURE = 'FAILURE'

export async function startServer() {
  const server = await createServer()
  try {
    await server.start()
  } catch (error) {
    logError({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'startServer',
      message: FAILURE,
      error,
      logger: server.logger
    })
    throw error
  }

  if (config.get('referenceData.autoStartCacheRefresh')) {
    // Fire-and-forget: hydrate() never rejects (internal failures are captured in
    // its result), so this cannot block or crash server startup; readiness is
    // reported independently through GET /health/ready.
    startCacheRefreshLifecycle().catch((error) =>
      logError({
        journey: LOG_JOURNEY,
        entity: 'CACHE-REFRESH',
        fn: 'startServer',
        message: 'STARTUP-HYDRATION-FAILURE',
        error,
        logger: server.logger
      })
    )
  }

  logInfo({
    journey: LOG_JOURNEY,
    entity: LOG_ENTITY,
    fn: 'startServer',
    message: 'SUCCESS',
    data: { port: config.get('port') },
    logger: server.logger
  })
  server.logger.info(
    `Access your backend on http://localhost:${config.get('port')}`
  )

  return server
}
