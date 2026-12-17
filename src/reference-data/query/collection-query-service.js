// Step 15: Query Module use cases built on top of the common engine. Reads active
// data only through the injected In-Memory Data Store — never persistence, never the
// authentication client, never the Cache Refresh Module.

import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { REPRESENTATIONS } from '#/common/domain/representations.js'
import { LOG_EVENTS } from '#/common/domain/log-events.js'
import {
  recordCounter,
  recordDuration,
  METRIC_NAMES
} from '#/common/helpers/observability/metrics.js'
import { parseCollectionQuery } from './query-request-parser.js'
import { runCollectionQuery } from './collection-query-engine.js'
import { calculateDeterministicEtag } from './result-etag.js'
import { formatLogMessage } from '#/common/helpers/logging/trace-log.js'

const NOOP_LOGGER = { debug: () => {} }
const LOG_JOURNEY = 'REFERENCE-DATA-QUERY'
const LOG_ENTITY = 'COLLECTION'

// Safe query-completion summary: dataset, view, whether the request was filtered,
// and counts only — never the free-text search string, exact coordinates, or
// returned record content.
function logQueryCompleted(
  logger,
  { dataset, view, filtered, resultCount, totalCount, durationMs }
) {
  logger.debug(
    {
      event: LOG_EVENTS.QUERY_COMPLETED,
      dataset,
      view,
      filtered,
      resultCount,
      totalCount,
      durationMs
    },
    formatLogMessage({
      journey: LOG_JOURNEY,
      entity: LOG_ENTITY,
      fn: 'logQueryCompleted',
      message: 'SUCCESS',
      data: { dataset, view, resultCount, totalCount, durationMs }
    })
  )
  recordCounter(METRIC_NAMES.QUERY_REQUESTS_TOTAL, 1, { dataset, view })
  recordDuration(METRIC_NAMES.QUERY_DURATION_MS, durationMs, { dataset, view })
}

function raise(code, message) {
  const error = new Error(message)
  error.code = code
  error.retryable = code === SERVICE_ERROR_CODES.REFERENCE_DATA_UNAVAILABLE
  throw error
}

function getRawRecords(collection, config) {
  return config.format === 'geojson' ? collection.features : collection.items
}

// prepareRecords enrichment (e.g. denormalised search fields) is for internal
// filter/search/sort matching only; output must always reflect the original raw
// record, in every view, so internal fields never leak into API responses.
function getPreparedRecords(rawRecords, collection, config, related) {
  return config.prepareRecords
    ? config.prepareRecords(rawRecords, collection, related)
    : rawRecords
}

// Active snapshots of the config's related datasets, read from the store only; an
// unloaded dataset is simply absent (callers degrade, e.g. unresolved names are null).
function loadRelatedCollections(store, config) {
  return Object.fromEntries(
    config.relatedDatasets.map((dataset) => [
      dataset,
      store.getCollection(dataset)
    ])
  )
}

// Valid-format requested ids that are not in the dataset at all (inactive records
// are present, just filtered out), in request order.
function findUnresolvedIds(parsedRequest, rawByGuid, config) {
  if (!config.reportUnresolvedIds || !parsedRequest.ids) {
    return undefined
  }
  return parsedRequest.ids.filter((id) => !rawByGuid.has(id))
}

function buildRawRecordLookup(rawRecords, config) {
  return new Map(rawRecords.map((record) => [config.getGuid(record), record]))
}

function buildProjectionContext(
  collection,
  config,
  parsedRequest,
  projectionContext,
  related
) {
  return {
    ...(config.buildContext ? config.buildContext(collection, related) : {}),
    ...projectionContext,
    ...parsedRequest.customFilterValues
  }
}

function projectRecord(record, config, view, context) {
  if (config.recordProjector) {
    return config.recordProjector(record, context)
  }
  if (view !== REPRESENTATIONS.MOBILE) {
    return record
  }
  if (!config.mobileProjector) {
    raise(
      SERVICE_ERROR_CODES.INTERNAL_ERROR,
      `No mobile projector configured for dataset "${config.dataset}"`
    )
  }
  return config.mobileProjector(record, context)
}

// Deterministic, request-shape-sensitive ETag: two requests producing the same
// filtered view of the same collection revision get the same ETag; a changed
// collection or a materially different request never collides.
function calculateResultEtag(metadata, parsedRequest) {
  return calculateDeterministicEtag({
    collectionId: metadata.collectionId,
    version: metadata.version,
    request: parsedRequest
  })
}

function loadSnapshot(store, dataset) {
  const collection = store.getCollection(dataset)
  const metadata = store.getCollectionMetadata(dataset)
  if (collection === undefined || metadata === undefined) {
    raise(
      SERVICE_ERROR_CODES.REFERENCE_DATA_UNAVAILABLE,
      `${dataset} is not currently available.`
    )
  }
  return { collection, metadata }
}

function queryCollection(
  store,
  logger,
  config,
  rawQuery,
  projectionContext = {}
) {
  const startedAt = Date.now()
  const { collection, metadata } = loadSnapshot(store, config.dataset)
  const parsedRequest = parseCollectionQuery(config, rawQuery)
  const related = loadRelatedCollections(store, config)
  const rawRecords = getRawRecords(collection, config)
  const records = getPreparedRecords(rawRecords, collection, config, related)
  const rawByGuid = buildRawRecordLookup(rawRecords, config)
  const result = runCollectionQuery({ config, records, parsedRequest })
  const context = buildProjectionContext(
    collection,
    config,
    parsedRequest,
    projectionContext,
    related
  )

  logQueryCompleted(logger, {
    dataset: config.dataset,
    view: parsedRequest.view,
    filtered: !result.isFullCollectionRequest,
    resultCount: result.items.length,
    totalCount: result.totalCount,
    durationMs: Date.now() - startedAt
  })

  return {
    etag: calculateResultEtag(metadata, parsedRequest),
    metadata,
    view: parsedRequest.view,
    context,
    crs: collection.crs,
    totalCount: result.totalCount,
    offset: result.offset,
    limit: result.limit,
    isFullCollectionRequest: result.isFullCollectionRequest,
    unresolvedIds: findUnresolvedIds(parsedRequest, rawByGuid, config),
    items: result.items.map((record) =>
      projectRecord(
        rawByGuid.get(config.getGuid(record)),
        config,
        parsedRequest.view,
        context
      )
    )
  }
}

// Export read path: every match (offset/limit are ignored), projected lazily so a
// caller can stream rows without materialising a second, projected copy.
function queryAllMatches(
  store,
  logger,
  config,
  rawQuery,
  projectionContext = {}
) {
  const startedAt = Date.now()
  const { collection } = loadSnapshot(store, config.dataset)
  const filterQuery = { ...rawQuery }
  delete filterQuery.offset
  delete filterQuery.limit
  const parsedRequest = {
    ...parseCollectionQuery(config, filterQuery),
    isFullCollectionRequest: true
  }
  const related = loadRelatedCollections(store, config)
  const rawRecords = getRawRecords(collection, config)
  const records = getPreparedRecords(rawRecords, collection, config, related)
  const rawByGuid = buildRawRecordLookup(rawRecords, config)
  const result = runCollectionQuery({ config, records, parsedRequest })
  const context = buildProjectionContext(
    collection,
    config,
    parsedRequest,
    projectionContext,
    related
  )

  logQueryCompleted(logger, {
    dataset: config.dataset,
    view: 'export',
    filtered: true,
    resultCount: result.items.length,
    totalCount: result.totalCount,
    durationMs: Date.now() - startedAt
  })

  function* projectLazily() {
    for (const record of result.items) {
      yield projectRecord(
        rawByGuid.get(config.getGuid(record)),
        config,
        parsedRequest.view,
        context
      )
    }
  }

  return { totalCount: result.totalCount, records: projectLazily() }
}

function getItemById(
  store,
  logger,
  config,
  id,
  rawQuery,
  projectionContext = {}
) {
  const startedAt = Date.now()
  const { collection, metadata } = loadSnapshot(store, config.dataset)
  const parsedRequest = parseCollectionQuery(config, { ...rawQuery, ids: id })
  const rawRecords = getRawRecords(collection, config)
  const match = rawRecords.find((record) => config.getGuid(record) === id)

  if (!match) {
    raise(
      SERVICE_ERROR_CODES.REFERENCE_ITEM_NOT_FOUND,
      `No ${config.dataset} item found for id "${id}".`
    )
  }

  const context = buildProjectionContext(
    collection,
    config,
    parsedRequest,
    projectionContext,
    loadRelatedCollections(store, config)
  )

  logQueryCompleted(logger, {
    dataset: config.dataset,
    view: parsedRequest.view,
    filtered: false,
    resultCount: 1,
    totalCount: 1,
    durationMs: Date.now() - startedAt
  })

  return {
    etag: calculateResultEtag(metadata, { ...parsedRequest, ids: [id] }),
    metadata,
    view: parsedRequest.view,
    context,
    item: projectRecord(match, config, parsedRequest.view, context)
  }
}

/**
 * Creates an isolated Collection Query Module instance for full-collection/search/
 * item-by-GUID use cases shared by every dataset endpoint (Steps 16-20).
 */
export function createCollectionQueryService({ store, logger = NOOP_LOGGER }) {
  return {
    queryCollection: (config, rawQuery, projectionContext) =>
      queryCollection(store, logger, config, rawQuery, projectionContext),
    queryAllMatches: (config, rawQuery, projectionContext) =>
      queryAllMatches(store, logger, config, rawQuery, projectionContext),
    getItemById: (config, id, rawQuery, projectionContext) =>
      getItemById(store, logger, config, id, rawQuery, projectionContext)
  }
}
