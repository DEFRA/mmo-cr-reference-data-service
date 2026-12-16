import process from 'node:process'

import { logError } from '#/common/helpers/logging/trace-log.js'
import { startServer } from '#/common/helpers/start-server.js'

await startServer()

process.on('unhandledRejection', (error) => {
  logError({
    journey: 'SERVICE-LIFECYCLE',
    entity: 'PROCESS',
    fn: 'unhandledRejection',
    message: 'FAILURE',
    error
  })
  process.exitCode = 1
})
