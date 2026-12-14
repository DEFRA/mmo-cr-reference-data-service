// RD-4 performance evidence over a production-sized (20,000 vessel) collection,
// measured in-process against the real export controller, query service and store
// (the response stream is consumed directly, without HTTP).

import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createInMemoryDataStore } from '#/reference-data/in-memory-store/in-memory-data-store.js'
import { createCollectionQueryService } from '#/reference-data/query/collection-query-service.js'
import { vesselsQueryConfiguration } from '#/reference-data/query/vessels-query-configuration.js'
import { recordAuditEvent } from '#/common/helpers/observability/audit.js'
import { createStubSecurity } from '#/routes/route-test-helpers.js'
import { createVesselsExportController } from './vessels-export-controller.js'

vi.mock('#/common/helpers/observability/audit.js', async (importOriginal) => ({
  ...(await importOriginal()),
  recordAuditEvent: vi.fn()
}))

const VESSEL_COUNT = 20_000
const FIRST_CHUNK_BUDGET_MS = 1000
const MAX_ROW_BYTES = 1024

function buildVessels() {
  return Array.from({ length: VESSEL_COUNT }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: `Vessel ${index}`,
    namePln: null,
    identifiers: {
      cfr: `GBR${String(index).padStart(9, '0')}`,
      uvi: null,
      mmsi: null,
      ircs: null,
      externalMark: `PZ${index}`,
      registrationNumber: `PZ${index}`
    },
    administration: 'England',
    adminPort: { code: 'GBPLY' },
    typeCode: 'FISHING',
    registrationCountryCode: 'GBR',
    lengthOverallMetres: 10,
    status: index % 5 === 0 ? 'inactive' : 'active',
    activeFrom: '2015-03-17',
    activeTo: null
  }))
}

function startExport() {
  const store = createInMemoryDataStore()
  store.setCollection(
    'vessels',
    { items: buildVessels() },
    { collectionId: 'c1', schemaVersion: '1.0', version: 'v1' }
  )
  store.setCollection(
    'ports',
    { items: [{ code: 'GBPLY', name: 'Plymouth' }] },
    { collectionId: 'p1', schemaVersion: '1.0', version: 'pv1' }
  )
  const { exportHandler } = createVesselsExportController({
    config: vesselsQueryConfiguration,
    query: createCollectionQueryService({ store }),
    security: createStubSecurity({
      actorsByToken: {
        'export-token': {
          actorId: 'exporter',
          roles: ['reference-data.export']
        }
      }
    })
  })

  let stream
  const response = {
    code: () => response,
    header: () => response
  }
  const startedAt = performance.now()
  const result = exportHandler(
    {
      query: { format: 'csv' },
      headers: { authorization: 'Bearer export-token' },
      app: { correlationId: 'perf' }
    },
    {
      response: (payload) => {
        stream = payload
        return response
      }
    }
  )
  return { result, startedAt, getStream: () => stream }
}

describe('#vesselsExport performance (20,000 vessels)', () => {
  beforeEach(() => {
    vi.mocked(recordAuditEvent).mockClear()
  })

  test('the first CSV chunk is available within one second', async () => {
    const { result, startedAt, getStream } = startExport()
    await result
    const stream = getStream()

    const firstChunk = await stream[Symbol.asyncIterator]().next()
    const elapsedMs = performance.now() - startedAt
    stream.destroy()

    expect(firstChunk.value.toString()).toMatch(/^Vessel,PLN,/)
    expect(elapsedMs).toBeLessThan(FIRST_CHUNK_BUDGET_MS)
    // Abandoning the download part-way is never recorded as a completed export.
    expect(recordAuditEvent).not.toHaveBeenCalled()
  })

  test('is emitted as one small chunk per row, never one collection-sized string', async () => {
    const { result, getStream } = startExport()
    await result

    let chunkCount = 0
    let maxChunkBytes = 0
    for await (const chunk of getStream()) {
      chunkCount += 1
      maxChunkBytes = Math.max(maxChunkBytes, chunk.length)
    }

    // Active vessels only by default: 16,000 rows plus the header row.
    expect(chunkCount).toBe(16_001)
    expect(maxChunkBytes).toBeLessThan(MAX_ROW_BYTES)
    expect(recordAuditEvent).toHaveBeenCalledTimes(1)
  }, 30_000)
})
