#!/usr/bin/env node
// Explicit local-development entry point for Step 23 bootstrap. Never imported by
// application/server code — only invoked via `npm run reference-data:bootstrap`.

import process from 'node:process'

import { createLogger } from '#/common/helpers/logging/logger.js'
import {
  formatLogMessage,
  toSafeError
} from '#/common/helpers/logging/trace-log.js'
import { bootstrapLocalReferenceData } from './bootstrap-local-reference-data.js'

const logger = createLogger()
const LOG_JOURNEY = 'LOCAL-BOOTSTRAP'
const LOG_ENTITY = 'CLI'

try {
  const summary = await bootstrapLocalReferenceData()
  logger.info(
    summary,
    formatLogMessage({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'bootstrap-cli',
      message: 'SUMMARY',
      data: { status: summary.status }
    })
  )
  process.exitCode = summary.status === 'completed' ? 0 : 1
} catch (cause) {
  logger.error(
    { err: toSafeError(cause) },
    formatLogMessage({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'bootstrap-cli',
      message: 'FAILURE'
    })
  )
  process.exitCode = 1
}
