// RD-3: Admin UI vessel filters, sorts and record preparation, registered through the
// vessel query configuration. No user-supplied regular expressions: every text match
// is a plain case-insensitive contains/equals comparison.

import { VESSEL_ADMINISTRATIONS } from '#/common/domain/vessel-administrations.js'
import { DATASETS } from '#/common/domain/datasets.js'
import { raiseInvalid } from './query-request-parser.js'
import { resolvePln } from './vessels-projector.js'

const MAX_FILTER_VALUE_LENGTH = 200
const STATUS_ACTIVE = 'active'
const STATUS_INACTIVE = 'inactive'
const STATUS_VALUES = [STATUS_ACTIVE, STATUS_INACTIVE]

function toValueList(raw) {
  return Array.isArray(raw) ? raw : [raw]
}

function parseTextValue(param, raw) {
  if (typeof raw !== 'string') {
    raiseInvalid(`${param} must be a single string`)
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    raiseInvalid(`${param} must not be empty`)
  }
  if (trimmed.length > MAX_FILTER_VALUE_LENGTH) {
    raiseInvalid(`${param} is too long`)
  }
  return trimmed.toLowerCase()
}

// Repeatable enum parameter: every value must be allowed. Returned as a sorted,
// de-duplicated array (not a Set) so the parsed request serialises into the ETag.
function parseEnumValues(param, raw, allowed) {
  const values = toValueList(raw)
  const invalid = values.filter(
    (value) => typeof value !== 'string' || !allowed.includes(value)
  )
  if (invalid.length > 0) {
    raiseInvalid(
      `${param} contains unsupported value(s); allowed: ${allowed.join(', ')}`
    )
  }
  return [...new Set(values)].sort((a, b) => a.localeCompare(b))
}

function includesIgnoringCase(value, needle) {
  return typeof value === 'string' && value.toLowerCase().includes(needle)
}

// Port name resolved per request from the active ports dataset; an unresolved code
// yields a null name. Internal to filtering/sorting only — responses are always
// projected from the raw record, so this field never reaches the API.
function buildPortNamesByCode(portsCollection) {
  const items = Array.isArray(portsCollection?.items)
    ? portsCollection.items
    : []
  return new Map(items.map((port) => [port.code, port.name]))
}

export function prepareVesselRecords(records, _collection, related) {
  const portNamesByCode = buildPortNamesByCode(related[DATASETS.PORTS])
  return records.map((vessel) => ({
    ...vessel,
    resolvedAdminPortName: portNamesByCode.get(vessel.adminPort?.code) ?? null
  }))
}

export const VESSEL_ADMIN_CUSTOM_FILTERS = {
  name: {
    parse: (raw) => parseTextValue('name', raw),
    predicate: (vessel, needle) => includesIgnoringCase(vessel.name, needle)
  },
  pln: {
    parse: (raw) => parseTextValue('pln', raw),
    predicate: (vessel, expected) =>
      resolvePln(vessel)?.toLowerCase() === expected
  },
  adminPort: {
    parse: (raw) => parseTextValue('adminPort', raw),
    predicate: (vessel, needle) =>
      includesIgnoringCase(vessel.resolvedAdminPortName, needle) ||
      includesIgnoringCase(vessel.adminPort?.code, needle)
  },
  administration: {
    parse: (raw) =>
      parseEnumValues('administration', raw, VESSEL_ADMINISTRATIONS),
    predicate: (vessel, allowed) => allowed.includes(vessel.administration)
  },
  // `active` is the literal "active" status; `inactive` is every other status,
  // consistent with the common active rule.
  status: {
    parse: (raw) => parseEnumValues('status', raw, STATUS_VALUES),
    predicate: (vessel, allowed) =>
      allowed.includes(
        vessel.status === STATUS_ACTIVE ? STATUS_ACTIVE : STATUS_INACTIVE
      )
  }
}

export const VESSEL_ADMIN_SORT_FIELDS = {
  pln: (vessel) => resolvePln(vessel),
  administration: (vessel) => vessel.administration,
  adminPort: (vessel) => vessel.resolvedAdminPortName,
  status: (vessel) => vessel.status
}
