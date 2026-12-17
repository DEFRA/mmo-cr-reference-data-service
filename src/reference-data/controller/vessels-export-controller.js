// RD-4: authorised CSV export of the vessels collection. Transport concerns only —
// filtering, sorting and projection are the same Query Module path as the JSON
// endpoint (RD-3), so the file always matches what the admin UI table shows. Rows
// are streamed with backpressure; the collection is never rendered into one string.

import { Readable } from 'node:stream'

import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { CACHE_CONTROL } from '#/common/helpers/api/cache-control.js'
import {
  recordAuditEvent,
  AUDIT_OUTCOMES
} from '#/common/helpers/observability/audit.js'
import {
  formatVesselCsvHeader,
  formatVesselCsvRow
} from '#/reference-data/query/vessels-csv.js'
import { requireExportAccess } from './export-access.js'
import { traceHandler } from './trace-handler.js'

const LOG_JOURNEY = 'REFERENCE-DATA-QUERY'
const LOG_ENTITY = 'VESSELS-EXPORT'

const HTTP_STATUS_OK = 200
const CSV_FORMAT = 'csv'
const CSV_CONTENT_TYPE = 'text/csv; charset=utf-8'
const ISO_DATE_LENGTH = 10
const DEFAULT_CLOCK = { now: () => new Date().toISOString() }

const AUDIT_EVENT_TYPE = 'reference-data.vessels-export'
const AUDIT_ACTION = 'export-vessels'

// Parameters that never reach the query parser: `format` selects this handler, and
// pagination is ignored because an export always contains every match.
const NON_QUERY_PARAMETERS = new Set(['format', 'offset', 'limit'])
// Enum-valued parameters whose (non-sensitive) values may appear in the audit summary.
const AUDITED_VALUE_PARAMETERS = ['administration', 'status', 'sort']

function raiseInvalidFormat() {
  const error = new Error(`format must be "${CSV_FORMAT}"`)
  error.code = SERVICE_ERROR_CODES.INVALID_REQUEST
  error.retryable = false
  throw error
}

function stripNonQueryParameters(rawQuery) {
  return Object.fromEntries(
    Object.entries(rawQuery).filter(([key]) => !NON_QUERY_PARAMETERS.has(key))
  )
}

// Names of the supplied filters plus the enum values only; free-text and identifier
// filter values (name, pln, adminPort, query, ids) are never audited.
function summariseFilters(filterQuery) {
  const summary = {
    filters: Object.keys(filterQuery).sort((a, b) => a.localeCompare(b))
  }
  for (const name of AUDITED_VALUE_PARAMETERS) {
    if (filterQuery[name] !== undefined) {
      summary[name] = filterQuery[name]
    }
  }
  return summary
}

function buildFilename(clock) {
  return `vessels-${clock.now().slice(0, ISO_DATE_LENGTH)}.csv`
}

function* generateCsv({
  dataset,
  records,
  actorId,
  correlationId,
  summary,
  clock
}) {
  yield formatVesselCsvHeader()
  let rowCount = 0
  for (const vessel of records) {
    yield formatVesselCsvRow(vessel)
    rowCount += 1
  }
  // Reached only when the whole file was produced; an aborted or failed
  // download is never recorded as a successful export.
  recordAuditEvent({
    eventType: AUDIT_EVENT_TYPE,
    action: AUDIT_ACTION,
    outcome: AUDIT_OUTCOMES.SUCCESS,
    actorId,
    resource: {
      type: 'reference-data-export',
      dataset,
      rowCount,
      ...summary
    },
    correlationId,
    clock
  })
}

/**
 * @param {{ config: object, query: object, security: object, clock?: { now: () => string } }} deps
 */
export function createVesselsExportController({
  config,
  query,
  security,
  clock = DEFAULT_CLOCK
}) {
  async function exportHandler(request, h) {
    return traceHandler(
      {
        journey: LOG_JOURNEY,
        entity: LOG_ENTITY,
        fn: 'exportHandler',
        request
      },
      async () => {
        // Authorisation first: a caller without `reference-data.export` learns nothing
        // about the request, not even whether the parameters were valid.
        const actor = await requireExportAccess(request, security)

        if (request.query.format !== CSV_FORMAT) {
          raiseInvalidFormat()
        }

        const filterQuery = stripNonQueryParameters(request.query)
        const { records } = query.queryAllMatches(config, filterQuery)

        const stream = Readable.from(
          generateCsv({
            dataset: config.dataset,
            clock,
            records,
            actorId: actor.actorId,
            correlationId: request.app.correlationId,
            summary: summariseFilters(filterQuery)
          }),
          { objectMode: false }
        )

        return h
          .response(stream)
          .code(HTTP_STATUS_OK)
          .header('Content-Type', CSV_CONTENT_TYPE)
          .header(
            'Content-Disposition',
            `attachment; filename="${buildFilename(clock)}"`
          )
          .header('Cache-Control', CACHE_CONTROL.NO_STORE)
      }
    )
  }

  return { exportHandler }
}
