import { describe, expect, test } from 'vitest'

import {
  escapeCsvCell,
  formatVesselCsvHeader,
  formatVesselCsvRow
} from './vessels-csv.js'

describe('#escapeCsvCell', () => {
  test('leaves a plain value untouched and renders null/undefined as empty', () => {
    expect(escapeCsvCell('Achilles')).toBe('Achilles')
    expect(escapeCsvCell(null)).toBe('')
    expect(escapeCsvCell(undefined)).toBe('')
  })

  test.each([
    ['a comma', 'Smith, Jones', '"Smith, Jones"'],
    ['a double quote', 'The "Star"', '"The ""Star"""'],
    ['an LF', 'a\nb', '"a\nb"'],
    ['a CRLF', 'a\r\nb', '"a\r\nb"']
  ])('quotes a value containing %s (RFC 4180)', (_label, input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected)
  })

  test.each(['=', '+', '-', '@', '\t', '\r'])(
    'prefixes a value starting with %j so spreadsheets never evaluate it',
    (trigger) => {
      expect(escapeCsvCell(`${trigger}cmd`)).toBe(
        trigger === '\r' ? `"'${trigger}cmd"` : `'${trigger}cmd`
      )
    }
  )

  test('neutralises the formula before quoting it', () => {
    expect(escapeCsvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
  })

  test('does not prefix a trigger character that is not the first character', () => {
    expect(escapeCsvCell('a=b')).toBe('a=b')
  })
})

describe('#formatVesselCsvHeader / #formatVesselCsvRow', () => {
  test('emits the agreed column order with CRLF line endings', () => {
    expect(formatVesselCsvHeader()).toBe(
      'Vessel,PLN,RSS,Administration,Admin port,Port code,CFR number,Status\r\n'
    )
  })

  test('formats a projected vessel and maps status to Active/Inactive', () => {
    const vessel = {
      name: 'Achilles',
      pln: 'PH1234',
      identifiers: { registrationNumber: 'RSS1' },
      administration: 'England',
      adminPort: { code: 'GBPLY', name: 'Plymouth' },
      cfr: 'GBR000A1234',
      status: 'active'
    }

    expect(formatVesselCsvRow(vessel)).toBe(
      'Achilles,PH1234,RSS1,England,Plymouth,GBPLY,GBR000A1234,Active\r\n'
    )
    expect(formatVesselCsvRow({ ...vessel, status: 'decommissioned' })).toMatch(
      /,Inactive\r\n$/
    )
  })

  test('leaves cells empty when a vessel has no admin port, CFR or RSS', () => {
    expect(
      formatVesselCsvRow({
        name: 'Orphan',
        pln: null,
        identifiers: {},
        administration: 'Wales',
        adminPort: null,
        cfr: null,
        status: 'inactive'
      })
    ).toBe('Orphan,,,Wales,,,,Inactive\r\n')
  })
})
