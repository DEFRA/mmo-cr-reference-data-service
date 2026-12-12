// Step 15: reusable dataset query-configuration mechanism. Each dataset step (16-20)
// registers one of these instead of modifying the common query engine.

import { guidSchema } from '#/common/schemas/fragments/guid.js'

const DEFAULT_PAGINATION_LIMIT = 50
const MAX_PAGINATION_LIMIT = 500

function assertFunction(value, name) {
  if (typeof value !== 'function') {
    throw new TypeError(`Query configuration "${name}" must be a function`)
  }
}

function assertNoDuplicateNames(entries, label) {
  const seen = new Set()
  for (const name of entries) {
    if (seen.has(name)) {
      throw new Error(`Duplicate ${label} name: "${name}"`)
    }
    seen.add(name)
  }
}

function assertBasicFields(dataset, format, getGuid) {
  if (typeof dataset !== 'string' || dataset.length === 0) {
    throw new Error('Query configuration requires a non-empty "dataset"')
  }
  if (format !== 'json' && format !== 'geojson') {
    throw new Error(`Query configuration "format" must be "json" or "geojson"`)
  }
  assertFunction(getGuid, 'getGuid')
}

function assertExactFilters(exactFilters) {
  assertNoDuplicateNames(
    exactFilters.map((filter) => filter.param),
    'exact filter param'
  )
  for (const filter of exactFilters) {
    assertFunction(filter.getValue, `exactFilters.${filter.param}.getValue`)
  }
}

function assertCustomFilters(customFilters, exactFilterParams) {
  assertNoDuplicateNames(Object.keys(customFilters), 'custom filter param')
  for (const [param, filter] of Object.entries(customFilters)) {
    assertFunction(filter.parse, `customFilters.${param}.parse`)
    assertFunction(filter.predicate, `customFilters.${param}.predicate`)
  }

  const overlap = Object.keys(customFilters).filter((param) =>
    exactFilterParams.has(param)
  )
  if (overlap.length > 0) {
    throw new Error(
      `Custom filter param(s) conflict with exact filter param(s): ${overlap.join(', ')}`
    )
  }
}

function assertCompositeFilterParams(
  filter,
  singleParamNames,
  compositeParamNames
) {
  for (const param of filter.params) {
    if (singleParamNames.has(param) || compositeParamNames.has(param)) {
      throw new Error(
        `compositeFilters param "${param}" conflicts with an existing filter param`
      )
    }
    compositeParamNames.add(param)
  }
}

function assertCompositeFilters(compositeFilters, singleParamNames) {
  assertNoDuplicateNames(
    compositeFilters.map((filter) => filter.name),
    'composite filter name'
  )
  const compositeParamNames = new Set()
  for (const filter of compositeFilters) {
    if (!Array.isArray(filter.params) || filter.params.length === 0) {
      throw new Error(
        `compositeFilters.${filter.name}.params must be a non-empty array`
      )
    }
    assertFunction(filter.parse, `compositeFilters.${filter.name}.parse`)
    assertFunction(
      filter.predicate,
      `compositeFilters.${filter.name}.predicate`
    )
    assertCompositeFilterParams(filter, singleParamNames, compositeParamNames)
  }
}

function assertOptionalFunctions({
  sortFields,
  activeField,
  mobileProjector,
  recordProjector,
  prepareRecords,
  buildContext
}) {
  for (const accessor of Object.values(sortFields)) {
    assertFunction(accessor, 'sortFields entry')
  }
  if (activeField !== null) {
    assertFunction(activeField, 'activeField')
  }
  if (mobileProjector !== null) {
    assertFunction(mobileProjector, 'mobileProjector')
  }
  if (recordProjector !== null) {
    assertFunction(recordProjector, 'recordProjector')
  }
  if (prepareRecords !== null) {
    assertFunction(prepareRecords, 'prepareRecords')
  }
  if (buildContext !== null) {
    assertFunction(buildContext, 'buildContext')
  }
}

/**
 * @param {Object} input
 * @param {string} input.dataset one of the DATASETS identifiers
 * @param {'json'|'geojson'} input.format
 * @param {(record: object) => string} input.getGuid
 * @param {import('joi').Schema} [input.idSchema] validates each `ids`/`{id}` value;
 *   defaults to `guidSchema` so every dataset without an explicit override keeps
 *   requiring GUIDs (additive seam — see map-statistical-areas-query-configuration.js
 *   for a dataset that overrides it to validate ArcGIS OBJECTID strings instead).
 * @param {string} [input.crs] GeoJSON datasets only: the CRS label surfaced in the
 *   collection response's `metadata.crs`; defaults to `null`, meaning the controller
 *   falls back to its own default (`EPSG:4326`).
 * @param {Array<{param:string, getValue:(record:object)=>*, caseInsensitive?:boolean}>} [input.exactFilters]
 * @param {Array<(record:object)=>string|null|undefined>} [input.textSearchFields]
 * @param {Object.<string, {parse:(raw:string)=>*, predicate:(record:object,value:*)=>boolean}>} [input.customFilters]
 * @param {Array<{name:string, params:string[], parse:(rawQuery:object)=>*, predicate:(record:object,value:*)=>boolean}>} [input.compositeFilters]
 *   multi-parameter filters (e.g. lat/lon/radius) that must be supplied all-or-none;
 *   `parse` runs once, given the raw query object, only when every param is present.
 * @param {Object.<string, (record:object)=>*>} [input.sortFields]
 * @param {Array<{field:string, direction:'asc'|'desc'}>} [input.defaultSort]
 * @param {(record:object)=>boolean|undefined} [input.activeField]
 * @param {(record:object, context:object)=>object} [input.mobileProjector]
 * @param {(record:object, context:object)=>object} [input.recordProjector] single
 *   projection applied to every record regardless of `view` (e.g. vessels, RD-2); takes
 *   precedence over `mobileProjector`.
 * @param {string[]} [input.inactiveOverrideFilters] custom-filter params that, when supplied,
 *   replace the default exclusion of inactive records (e.g. vessels `status`).
 * @param {boolean} [input.reportUnresolvedIds] when true, a request supplying `ids` also
 *   reports the valid-format ids that are not in the dataset (`unresolvedIds`).
 * @param {boolean} [input.ignoreView] when true, any `view` value is accepted and has no
 *   effect on content (no `400` for an unsupported view).
 * @param {string[]} [input.relatedDatasets] other datasets whose active snapshots are
 *   read from the store per request and passed as `related` (keyed by dataset) to
 *   `prepareRecords` and `buildContext`.
 * @param {{defaultLimit?:number, maxLimit?:number, allowPagination?:boolean}} [input.pagination]
 * @param {(records:object[], collection:object, related:object)=>object[]} [input.prepareRecords] optional
 *   per-request record enrichment (e.g. denormalising a lookup field); must return new
 *   objects rather than mutating its input.
 * @param {(collection:object, related:object)=>object} [input.buildContext] optional collection-derived
 *   projection context (e.g. lookup indexes), merged before per-request context.
 */
export function createQueryConfiguration({
  dataset,
  format,
  getGuid,
  idSchema = guidSchema,
  crs = null,
  exactFilters = [],
  textSearchFields = [],
  customFilters = {},
  compositeFilters = [],
  sortFields = {},
  defaultSort = [],
  activeField = null,
  mobileProjector = null,
  recordProjector = null,
  ignoreView = false,
  inactiveOverrideFilters = [],
  reportUnresolvedIds = false,
  relatedDatasets = [],
  pagination = {},
  prepareRecords = null,
  buildContext = null
} = {}) {
  assertBasicFields(dataset, format, getGuid)
  assertExactFilters(exactFilters)

  const exactFilterParams = new Set(exactFilters.map((filter) => filter.param))
  assertCustomFilters(customFilters, exactFilterParams)

  const singleParamNames = new Set([
    ...exactFilterParams,
    ...Object.keys(customFilters)
  ])
  assertCompositeFilters(compositeFilters, singleParamNames)

  assertOptionalFunctions({
    sortFields,
    activeField,
    mobileProjector,
    recordProjector,
    prepareRecords,
    buildContext
  })

  return Object.freeze({
    dataset,
    format,
    getGuid,
    idSchema,
    crs,
    prepareRecords,
    buildContext,
    exactFilters: Object.freeze(exactFilters),
    textSearchFields: Object.freeze(textSearchFields),
    customFilters: Object.freeze(customFilters),
    compositeFilters: Object.freeze(compositeFilters),
    sortFields: Object.freeze(sortFields),
    defaultSort: Object.freeze(defaultSort),
    activeField,
    mobileProjector,
    recordProjector,
    ignoreView,
    inactiveOverrideFilters: Object.freeze([...inactiveOverrideFilters]),
    reportUnresolvedIds,
    relatedDatasets: Object.freeze([...relatedDatasets]),
    pagination: Object.freeze({
      defaultLimit: pagination.defaultLimit ?? DEFAULT_PAGINATION_LIMIT,
      maxLimit: pagination.maxLimit ?? MAX_PAGINATION_LIMIT,
      allowPagination: pagination.allowPagination ?? true
    })
  })
}
