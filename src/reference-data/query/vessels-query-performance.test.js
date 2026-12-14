// RD-3 performance evidence: p95 latency of the vessel query path over a
// production-sized (20,000 vessel) collection, measured in-process against the real
// query service and store (no HTTP/serialisation).

import { describe, expect, test } from 'vitest'

import { createInMemoryDataStore } from '#/reference-data/in-memory-store/in-memory-data-store.js'
import { VESSEL_ADMINISTRATIONS } from '#/common/domain/vessel-administrations.js'
import { createCollectionQueryService } from './collection-query-service.js'
import { vesselsQueryConfiguration } from './vessels-query-configuration.js'

const VESSEL_COUNT = 20_000
const PORT_COUNT = 200
const ITERATIONS = 40
const FILTER_P95_BUDGET_MS = 150
const IDS_P95_BUDGET_MS = 300

function guid(index) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
}

function buildVessels() {
  return Array.from({ length: VESSEL_COUNT }, (_, index) => ({
    id: guid(index),
    name: `Vessel ${index} ${index % 7 === 0 ? 'Star' : 'Wave'}`,
    namePln: null,
    identifiers: {
      cfr: `GBR${String(index).padStart(9, '0')}`,
      uvi: null,
      mmsi: null,
      ircs: null,
      externalMark: `PZ${index}`,
      registrationNumber: `PZ${index}`
    },
    administration:
      VESSEL_ADMINISTRATIONS[index % VESSEL_ADMINISTRATIONS.length],
    adminPort: index % 11 === 0 ? null : { code: `PORT${index % PORT_COUNT}` },
    typeCode: 'FISHING',
    registrationCountryCode: 'GBR',
    lengthOverallMetres: 8 + (index % 20),
    status: index % 5 === 0 ? 'inactive' : 'active',
    activeFrom: '2015-03-17',
    activeTo: null
  }))
}

function createService() {
  const store = createInMemoryDataStore()
  store.setCollection(
    'ports',
    {
      items: Array.from({ length: PORT_COUNT }, (_, index) => ({
        code: `PORT${index}`,
        name: `Port ${index}`
      }))
    },
    { collectionId: 'p1', schemaVersion: '1.0', version: 'pv1' }
  )
  store.setCollection(
    'vessels',
    { items: buildVessels() },
    { collectionId: 'c1', schemaVersion: '1.0', version: 'v1' }
  )
  return createCollectionQueryService({ store })
}

function p95(durations) {
  const sorted = [...durations].sort((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * 0.95) - 1]
}

function measureP95(service, rawQuery) {
  // Warm-up so JIT compilation does not dominate the sample.
  service.queryCollection(vesselsQueryConfiguration, rawQuery)
  const durations = []
  for (let index = 0; index < ITERATIONS; index++) {
    const startedAt = performance.now()
    service.queryCollection(vesselsQueryConfiguration, rawQuery)
    durations.push(performance.now() - startedAt)
  }
  return p95(durations)
}

describe('#vessels query performance (20,000 vessels)', () => {
  const service = createService()

  test.each([
    [
      'combined filters, sorted by adminPort',
      {
        name: 'star',
        administration: ['Wales', 'Scotland'],
        status: ['active', 'inactive'],
        adminPort: 'port 1',
        sort: 'adminPort',
        limit: '50'
      }
    ],
    ['pln exact with sort', { pln: 'pz42', sort: '-pln', limit: '50' }],
    [
      'status override with administration sort',
      { status: 'inactive', sort: 'administration', limit: '50' }
    ],
    [
      'free text with filters',
      { query: 'pz1', administration: 'England', limit: '20' }
    ]
  ])('%s has p95 within budget', (_label, rawQuery) => {
    expect(measureP95(service, rawQuery)).toBeLessThanOrEqual(
      FILTER_P95_BUDGET_MS
    )
  })

  test('resolving 50 ids has p95 within budget', () => {
    const ids = Array.from({ length: 48 }, (_, index) => guid(index * 100 + 1))
    ids.push('99999999-9999-4999-8999-999999999991')
    ids.push('99999999-9999-4999-8999-999999999992')
    expect(measureP95(service, { ids: ids.join(',') })).toBeLessThanOrEqual(
      IDS_P95_BUDGET_MS
    )
  })
})
