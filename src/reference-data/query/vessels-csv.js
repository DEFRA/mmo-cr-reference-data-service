// RD-4: CSV presentation of the vessel representation (RFC 4180 quoting with CSV
// formula-injection protection). Pure and stream-friendly: rows are formatted one at a
// time so the whole export is never held in memory.

import { isVesselActive } from './vessels-projector.js'

const CRLF = '\r\n'
const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r]/
const NEEDS_QUOTING_PATTERN = /[",\r\n]/

export const VESSEL_CSV_COLUMNS = Object.freeze([
  { header: 'Vessel', getValue: (vessel) => vessel.name },
  { header: 'PLN', getValue: (vessel) => vessel.pln },
  {
    header: 'RSS',
    getValue: (vessel) => vessel.identifiers?.registrationNumber
  },
  { header: 'Administration', getValue: (vessel) => vessel.administration },
  { header: 'Admin port', getValue: (vessel) => vessel.adminPort?.name },
  { header: 'Port code', getValue: (vessel) => vessel.adminPort?.code },
  { header: 'CFR number', getValue: (vessel) => vessel.cfr },
  {
    header: 'Status',
    getValue: (vessel) => (isVesselActive(vessel) ? 'Active' : 'Inactive')
  }
])

/**
 * A cell starting with a formula trigger is prefixed with a single quote before
 * CSV escaping, so spreadsheet software never evaluates it.
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) {
    return ''
  }
  let text = String(value)
  if (FORMULA_PREFIX_PATTERN.test(text)) {
    text = `'${text}`
  }
  return NEEDS_QUOTING_PATTERN.test(text)
    ? `"${text.replaceAll('"', '""')}"`
    : text
}

function formatRow(cells) {
  return `${cells.map(escapeCsvCell).join(',')}${CRLF}`
}

export function formatVesselCsvHeader() {
  return formatRow(VESSEL_CSV_COLUMNS.map((column) => column.header))
}

/** @param {object} vessel a projected vessel (see vessels-projector.js) */
export function formatVesselCsvRow(vessel) {
  return formatRow(VESSEL_CSV_COLUMNS.map((column) => column.getValue(vessel)))
}
