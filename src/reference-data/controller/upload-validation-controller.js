// Reference Data Controller: full collection upload validation-only mode (Step 21) and
// atomic full collection replacement (Step 22). Owns Hapi request/response mapping
// only — authenticates/authorises through the injected Validation Module client, and
// delegates all validation/normalisation/persistence/activation coordination to the
// Command Module. Never accesses S3/Floci directly, never updates the In-Memory Data
// Store directly, never triggers cache refresh.

import { CACHE_CONTROL } from '#/common/helpers/api/cache-control.js'
import {
  DATASET_FORMAT,
  getDatasetCapabilities
} from '#/common/domain/datasets.js'
import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { LOG_EVENTS } from '#/common/domain/log-events.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import {
  recordCounter,
  recordDuration,
  METRIC_NAMES
} from '#/common/helpers/observability/metrics.js'
import {
  recordAuditEvent,
  AUDIT_OUTCOMES
} from '#/common/helpers/observability/audit.js'
import {
  extractSingleUploadedFile,
  parseUploadedFileContent,
  resolveUploadMetadata,
  validateCollectionUpload,
  buildReferenceContext,
  replaceCollection
} from '#/reference-data/command/index.js'
import { PROCESSING_STAGE } from '#/reference-data/cache-refresh/dataset-processing.js'
import { calculateDeterministicEtag } from '#/reference-data/query/result-etag.js'
import { requireWriteAccess } from './write-access.js'
import { formatLogMessage } from '#/common/helpers/logging/trace-log.js'

const HTTP_STATUS_OK = 200
const DEFAULT_CLOCK = { now: () => new Date().toISOString() }
const fallbackLogger = createLogger()
const LOG_JOURNEY = 'REFERENCE-DATA-UPLOAD'
const LOG_ENTITY = 'COLLECTION'
const STARTED = 'STARTED'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'
const traceMessage = (fn, message, data) =>
  formatLogMessage({
    journey: LOG_JOURNEY,
    entity: LOG_ENTITY,
    fn,
    message,
    data
  })

const AUDIT_EVENT_TYPES = Object.freeze({
  VALIDATION_UPLOAD: 'reference-data.validation-upload',
  COLLECTION_REPLACEMENT: 'reference-data.collection-replacement'
})

const AUDIT_ACTIONS = Object.freeze({
  VALIDATE_COLLECTION: 'validate-collection',
  REPLACE_COLLECTION: 'replace-collection'
})

function buildResource(dataset, extra) {
  return { type: 'reference-data-collection', dataset, ...extra }
}

function raiseValidationFailure({ dataset, stage, errors }) {
  const error = new Error(
    `The uploaded ${dataset} collection contains validation errors.`
  )
  error.code =
    stage === PROCESSING_STAGE.STRUCTURAL_VALIDATION
      ? SERVICE_ERROR_CODES.SCHEMA_VALIDATION_FAILED
      : SERVICE_ERROR_CODES.BUSINESS_VALIDATION_FAILED
  error.dataset = dataset
  error.retryable = false
  error.details = errors
  throw error
}

function countKeysFor(dataset) {
  return getDatasetCapabilities(dataset).format === DATASET_FORMAT.GEOJSON
    ? {
        receivedFeatureCount: 'receivedCount',
        normalisedFeatureCount: 'normalisedCount'
      }
    : {
        receivedItemCount: 'receivedCount',
        normalisedItemCount: 'normalisedCount'
      }
}

function buildValidationSuccessBody({ dataset, result, metadata }) {
  const counts = Object.fromEntries(
    Object.entries(countKeysFor(dataset)).map(([publicKey, resultKey]) => [
      publicKey,
      result[resultKey]
    ])
  )

  return {
    dataset,
    valid: true,
    schemaVersion: metadata.schemaVersion,
    version: metadata.version,
    ...counts,
    changed: result.changed,
    warnings: result.warnings
  }
}

function buildReplacementSuccessBody({ dataset, replacement }) {
  const base = {
    dataset,
    collectionId: replacement.collection.collectionId,
    schemaVersion: replacement.collection.schemaVersion,
    version: replacement.collection.version,
    status: 'active',
    itemCount: replacement.collection.itemCount,
    etag: replacement.collection.etag,
    checksum: replacement.collection.checksum,
    sizeBytes: replacement.collection.sizeBytes,
    manifest: replacement.manifest,
    warnings: replacement.warnings
  }

  if (replacement.outcome === 'idempotent') {
    return { ...base, idempotent: true }
  }

  return {
    ...base,
    ...(replacement.previousCollection
      ? { previousCollection: replacement.previousCollection }
      : {})
  }
}

function parseIfMatch(headerValue) {
  return typeof headerValue === 'string' ? headerValue.trim() : undefined
}

function isFullReplacement(query) {
  return query.validateOnly !== 'true'
}

function auditValidationUpload({ outcome, dataset, actorId, correlationId }) {
  recordAuditEvent({
    eventType: AUDIT_EVENT_TYPES.VALIDATION_UPLOAD,
    action: AUDIT_ACTIONS.VALIDATE_COLLECTION,
    outcome,
    actorId,
    resource: buildResource(dataset),
    correlationId
  })
}

function auditReplacement({ outcome, dataset, actorId, correlationId, extra }) {
  recordAuditEvent({
    eventType: AUDIT_EVENT_TYPES.COLLECTION_REPLACEMENT,
    action: AUDIT_ACTIONS.REPLACE_COLLECTION,
    outcome,
    actorId,
    resource: buildResource(dataset, extra),
    correlationId
  })
}

function recordReplacementFailureMetrics(dataset, durationMs) {
  recordCounter(METRIC_NAMES.COLLECTION_REPLACEMENT_FAILURES_TOTAL, 1, {
    dataset
  })
  recordDuration(METRIC_NAMES.COLLECTION_REPLACEMENT_DURATION_MS, durationMs, {
    dataset
  })
}

// Validates the uploaded collection without persisting anything (Step 21).
async function handleValidationOnly({
  logger,
  dataset,
  schemaVersion,
  collection,
  correlationId,
  metadata,
  actorId,
  store
}) {
  const startedAt = Date.now()
  logger.info(
    { event: LOG_EVENTS.VALIDATION_UPLOAD_STARTED, correlationId, dataset },
    traceMessage('handleValidationOnly', STARTED, { dataset })
  )

  const result = validateCollectionUpload({
    dataset,
    schemaVersion,
    collection,
    correlationId,
    referenceContext: buildReferenceContext({ dataset, collection, store })
  })
  const durationMs = Date.now() - startedAt

  if (!result.valid) {
    logger.warn(
      {
        event: LOG_EVENTS.VALIDATION_UPLOAD_FAILED,
        correlationId,
        dataset,
        failureStage: result.stage,
        durationMs
      },
      traceMessage('handleValidationOnly', FAILURE, { dataset, durationMs })
    )
    recordCounter(METRIC_NAMES.VALIDATION_UPLOAD_FAILURES_TOTAL, 1, { dataset })
    recordDuration(METRIC_NAMES.VALIDATION_UPLOAD_DURATION_MS, durationMs, {
      dataset
    })
    auditValidationUpload({
      outcome: AUDIT_OUTCOMES.FAILURE,
      dataset,
      actorId,
      correlationId
    })
    raiseValidationFailure({
      dataset,
      stage: result.stage,
      errors: result.errors
    })
  }

  logger.info(
    {
      event: LOG_EVENTS.VALIDATION_UPLOAD_COMPLETED,
      correlationId,
      dataset,
      warningCount: result.warnings.length,
      durationMs
    },
    traceMessage('handleValidationOnly', SUCCESS, { dataset, durationMs })
  )
  recordDuration(METRIC_NAMES.VALIDATION_UPLOAD_DURATION_MS, durationMs, {
    dataset
  })
  auditValidationUpload({
    outcome: AUDIT_OUTCOMES.VALIDATED,
    dataset,
    actorId,
    correlationId
  })

  return buildValidationSuccessBody({ dataset, result, metadata })
}

// Classifies a thrown replaceCollection() error into its safe log/audit outcome.
function classifyReplacementFailure(cause) {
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

function handleReplacementError({
  logger,
  cause,
  dataset,
  correlationId,
  actorId,
  durationMs
}) {
  const { outcome, event, level } = classifyReplacementFailure(cause)
  logger[level](
    { event, correlationId, dataset, errorCode: cause.code, durationMs },
    traceMessage('handleReplacementError', FAILURE, {
      dataset,
      errorCode: cause.code,
      durationMs
    })
  )
  recordReplacementFailureMetrics(dataset, durationMs)
  auditReplacement({ outcome, dataset, actorId, correlationId })
}

function handleReplacementInvalid({
  logger,
  replacement,
  dataset,
  correlationId,
  actorId,
  durationMs
}) {
  logger.warn(
    {
      event: LOG_EVENTS.COLLECTION_REPLACEMENT_FAILED,
      correlationId,
      dataset,
      failureStage: replacement.stage,
      durationMs
    },
    traceMessage('handleReplacementInvalid', FAILURE, { dataset, durationMs })
  )
  recordReplacementFailureMetrics(dataset, durationMs)
  auditReplacement({
    outcome: AUDIT_OUTCOMES.FAILURE,
    dataset,
    actorId,
    correlationId
  })
  raiseValidationFailure({
    dataset,
    stage: replacement.stage,
    errors: replacement.errors
  })
}

function logReplacementSuccess({
  logger,
  replacement,
  dataset,
  correlationId,
  durationMs
}) {
  const completedEvent =
    replacement.outcome === 'idempotent'
      ? LOG_EVENTS.COLLECTION_REPLACEMENT_IDEMPOTENT
      : LOG_EVENTS.COLLECTION_REPLACEMENT_COMPLETED
  logger.info(
    {
      event: completedEvent,
      correlationId,
      dataset,
      version: replacement.collection.version,
      idempotent: replacement.outcome === 'idempotent',
      durationMs
    },
    traceMessage('logReplacementSuccess', SUCCESS, {
      dataset,
      idempotent: replacement.outcome === 'idempotent',
      durationMs
    })
  )
}

function auditReplacementSuccess({
  replacement,
  dataset,
  actorId,
  correlationId
}) {
  auditReplacement({
    outcome:
      replacement.outcome === 'idempotent'
        ? AUDIT_OUTCOMES.IDEMPOTENT
        : AUDIT_OUTCOMES.SUCCESS,
    dataset,
    actorId,
    correlationId,
    extra: {
      collectionId: replacement.collection.collectionId,
      version: replacement.collection.version,
      previousCollectionId: replacement.previousCollection?.collectionId,
      previousVersion: replacement.previousCollection?.version,
      manifestVersion: replacement.manifest.version
    }
  })
}

function completeReplacement({
  logger,
  replacement,
  dataset,
  correlationId,
  durationMs,
  actorId
}) {
  logReplacementSuccess({
    logger,
    replacement,
    dataset,
    correlationId,
    durationMs
  })
  recordDuration(METRIC_NAMES.COLLECTION_REPLACEMENT_DURATION_MS, durationMs, {
    dataset
  })
  auditReplacementSuccess({ replacement, dataset, actorId, correlationId })
}

// Coordinates atomic full collection replacement (Step 22): persistence, manifest
// activation, and in-memory publication are all owned by replaceCollection() itself;
// this only adds safe logging/metrics/audit around its outcome.
async function handleFullReplacement({
  request,
  logger,
  dataset,
  metadata,
  collection,
  correlationId,
  actor,
  persistence,
  store,
  clock
}) {
  const startedAt = Date.now()
  logger.info(
    {
      event: LOG_EVENTS.COLLECTION_REPLACEMENT_STARTED,
      correlationId,
      dataset
    },
    traceMessage('handleFullReplacement', STARTED, { dataset })
  )

  let replacement
  try {
    replacement = await replaceCollection({
      dataset,
      schemaVersion: metadata.schemaVersion,
      collection,
      collectionVersion: metadata.version,
      ifMatch: parseIfMatch(request.headers['if-match']),
      correlationId,
      persistence,
      store,
      clock,
      actorId: actor.actorId
    })
  } catch (cause) {
    handleReplacementError({
      logger,
      cause,
      dataset,
      correlationId,
      actorId: actor.actorId,
      durationMs: Date.now() - startedAt
    })
    throw cause
  }

  const durationMs = Date.now() - startedAt

  if (replacement.outcome === 'invalid') {
    handleReplacementInvalid({
      logger,
      replacement,
      dataset,
      correlationId,
      actorId: actor.actorId,
      durationMs
    })
  }

  completeReplacement({
    logger,
    replacement,
    dataset,
    correlationId,
    durationMs,
    actorId: actor.actorId
  })

  return replacement
}

/**
 * @param {{ security: import('./read-access.js').SecurityDependencies, persistence?: import('#/common/contracts/reference-data-repository.js'), store?: import('#/common/contracts/in-memory-data-store.js'), clock?: { now: () => string } }} deps
 */
export function createUploadValidationController({
  security,
  persistence,
  store,
  clock = DEFAULT_CLOCK
}) {
  async function handler(request, h) {
    const { dataset } = request.params
    const logger = request.logger ?? fallbackLogger
    const actor = await requireWriteAccess(request, security)

    const file = extractSingleUploadedFile(request.payload)
    const collection = parseUploadedFileContent({ dataset, file })
    const metadata = resolveUploadMetadata({
      fields: {
        schemaVersion: request.payload.schemaVersion,
        version: request.payload.version,
        effectiveFrom: request.payload.effectiveFrom,
        description: request.payload.description
      },
      collection
    })
    const correlationId = request.app.correlationId

    if (!isFullReplacement(request.query)) {
      const body = await handleValidationOnly({
        logger,
        dataset,
        schemaVersion: metadata.schemaVersion,
        collection,
        correlationId,
        metadata,
        actorId: actor.actorId,
        store
      })

      return h
        .response(body)
        .code(HTTP_STATUS_OK)
        .header('Cache-Control', CACHE_CONTROL.NO_STORE)
    }

    const replacement = await handleFullReplacement({
      request,
      logger,
      dataset,
      metadata,
      collection,
      correlationId,
      actor,
      persistence,
      store,
      clock
    })

    return h
      .response(buildReplacementSuccessBody({ dataset, replacement }))
      .code(HTTP_STATUS_OK)
      .header('Cache-Control', CACHE_CONTROL.NO_STORE)
      .header(
        'ETag',
        calculateDeterministicEtag({
          collectionId: replacement.collection.collectionId,
          version: replacement.collection.version
        })
      )
  }

  return { handler }
}
