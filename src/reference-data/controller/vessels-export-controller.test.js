import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { createInMemoryDataStore } from '#/reference-data/in-memory-store/in-memory-data-store.js'
import { createCollectionQueryService } from '#/reference-data/query/collection-query-service.js'
import { vesselsQueryConfiguration } from '#/reference-data/query/vessels-query-configuration.js'
import {
  createStubSecurity,
  buildTestServerWithRoutes
} from '#/routes/route-test-helpers.js'
import { createVesselsExportController } from './vessels-export-controller.js'
import { recordAuditEvent } from '#/common/helpers/observability/audit.js'

vi.mock('#/common/helpers/observability/audit.js', async (importOriginal) => ({
  ...(await importOriginal()),
  recordAuditEvent: vi.fn()
}))

const PATH = '/__test/vessels'
const CLOCK = { now: () => '2026-09-17T23:59:59.000Z' }
const CSV_HEADER =
  'Vessel,PLN,RSS,Administration,Admin port,Port code,CFR number,Status\r\n'

function guid(index) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
}

function buildVessel(index, overrides = {}) {
  return {
    id: guid(index),
    name: `Vessel ${index}`,
    namePln: null,
    identifiers: {
      cfr: `GBR${String(index).padStart(9, '0')}`,
      uvi: null,
      mmsi: null,
      ircs: null,
      externalMark: `PZ${index}`,
      registrationNumber: `RSS${index}`
    },
    administration: 'England',
    adminPort: { code: 'GBPLY' },
    typeCode: 'FISHING',
    registrationCountryCode: 'GBR',
    lengthOverallMetres: 10,
    status: 'active',
    activeFrom: '2015-03-17',
    activeTo: null,
    ...overrides
  }
}

const SECURITY = createStubSecurity({
  actorsByToken: {
    'export-token': {
      actorId: 'exporter',
      roles: ['reference-data.read', 'reference-data.export']
    },
    'read-token': { actorId: 'reader', roles: ['reference-data.read'] },
    'upload-token': {
      actorId: 'uploader',
      roles: ['reference-data.upload']
    }
  }
})

async function buildServer(vessels) {
  const store = createInMemoryDataStore()
  store.setCollection(
    'vessels',
    { items: vessels },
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
    security: SECURITY,
    clock: CLOCK
  })
  return buildTestServerWithRoutes([
    { method: 'GET', path: PATH, handler: exportHandler }
  ])
}

function inject(server, queryString, token = 'export-token') {
  return server.inject({
    method: 'GET',
    url: `${PATH}?${queryString}`,
    headers: { authorization: `Bearer ${token}` }
  })
}

describe('#vesselsExportController', () => {
  let server

  afterAll(async () => {
    await server?.stop()
  })

  beforeEach(() => {
    vi.mocked(recordAuditEvent).mockClear()
  })

  test('returns the CSV with the agreed headers and column order', async () => {
    server = await buildServer([buildVessel(1, { name: 'Achilles' })])

    const response = await inject(server, 'format=csv')

    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8')
    expect(response.headers['content-disposition']).toBe(
      'attachment; filename="vessels-2026-09-17.csv"'
    )
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers.etag).toBeUndefined()
    expect(response.payload).toBe(
      `${CSV_HEADER}Achilles,PZ1,RSS1,England,Plymouth,GBPLY,GBR000000001,Active\r\n`
    )
  })

  test('applies the RD-3 filters and sort, and AC-4.1 status=inactive exports only inactive vessels', async () => {
    server = await buildServer([
      buildVessel(1, { name: 'Beta', status: 'inactive' }),
      buildVessel(2, { name: 'Alpha', status: 'inactive' }),
      buildVessel(3, { name: 'Gamma' })
    ])

    const response = await inject(
      server,
      'format=csv&status=inactive&sort=name'
    )

    const lines = response.payload.trimEnd().split('\r\n')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toMatch(/^Alpha,.*,Inactive$/)
    expect(lines[2]).toMatch(/^Beta,.*,Inactive$/)
  })

  test('ignores offset and limit so every match is exported', async () => {
    server = await buildServer([1, 2, 3].map((index) => buildVessel(index)))

    const response = await inject(server, 'format=csv&offset=2&limit=abc')

    expect(response.statusCode).toBe(200)
    expect(response.payload.trimEnd().split('\r\n')).toHaveLength(4)
  })

  test('returns only the header row when nothing matches', async () => {
    server = await buildServer([buildVessel(1)])

    const response = await inject(server, 'format=csv&name=zzz-no-match')

    expect(response.statusCode).toBe(200)
    expect(response.payload).toBe(CSV_HEADER)
  })

  test('AC-4.2 neutralises formula injection and quotes special characters', async () => {
    server = await buildServer([
      buildVessel(1, { name: '=HYPERLINK("x")' }),
      buildVessel(2, { name: 'Smith, Jones' })
    ])

    const response = await inject(server, 'format=csv&sort=pln')

    expect(response.payload).toContain('"\'=HYPERLINK(""x"")",PZ1,')
    expect(response.payload).toContain('"Smith, Jones",PZ2,')
  })

  test.each(['xml', 'CSV', ''])(
    'rejects the unsupported format %j with invalid_request',
    async (format) => {
      server = await buildServer([buildVessel(1)])

      const response = await inject(server, `format=${format}`)

      expect(response.statusCode).toBe(400)
      expect(JSON.parse(response.payload).error.code).toBe('invalid_request')
      expect(response.headers['content-type']).not.toMatch(/csv/)
    }
  )

  test('rejects a repeated format parameter', async () => {
    server = await buildServer([buildVessel(1)])

    const response = await inject(server, 'format=csv&format=csv')

    expect(response.statusCode).toBe(400)
  })

  test('rejects an invalid RD-3 filter before streaming any data', async () => {
    server = await buildServer([buildVessel(1)])

    const response = await inject(server, 'format=csv&status=bogus')

    expect(response.statusCode).toBe(400)
    expect(response.payload).not.toContain('Vessel,PLN')
  })

  test.each([
    ['AC-5.2 a read-only caller', 'read-token'],
    ['an upload-only caller', 'upload-token']
  ])('denies %s with 403 and returns no data', async (_label, token) => {
    server = await buildServer([buildVessel(1)])

    const response = await inject(server, 'format=csv', token)

    expect(response.statusCode).toBe(403)
    expect(response.payload).not.toContain('Vessel 1')
    expect(recordAuditEvent).not.toHaveBeenCalled()
  })

  test('denies a request with no or an invalid token with 401', async () => {
    server = await buildServer([buildVessel(1)])

    const response = await inject(server, 'format=csv', 'unknown-token')

    expect(response.statusCode).toBe(401)
    expect(recordAuditEvent).not.toHaveBeenCalled()
  })

  test('audits a successful export with actor, row count and a safe filter summary only', async () => {
    server = await buildServer([
      buildVessel(1, { name: 'Secret Vessel' }),
      buildVessel(2, { name: 'Secret Two', status: 'inactive' })
    ])

    await inject(server, 'format=csv&status=inactive&name=Secret&sort=pln')

    expect(recordAuditEvent).toHaveBeenCalledTimes(1)
    const event = vi.mocked(recordAuditEvent).mock.calls[0][0]
    expect(event).toMatchObject({
      eventType: 'reference-data.vessels-export',
      action: 'export-vessels',
      outcome: 'success',
      actorId: 'exporter',
      resource: {
        type: 'reference-data-export',
        dataset: 'vessels',
        rowCount: 1,
        filters: ['name', 'sort', 'status'],
        status: 'inactive',
        sort: 'pln'
      }
    })
    expect(JSON.stringify(event)).not.toContain('Secret')
    expect(JSON.stringify(event)).not.toContain('PZ')
  })

  test('streams a 20,000-vessel export incrementally', async () => {
    const vessels = Array.from({ length: 20_000 }, (_, index) =>
      buildVessel(index)
    )
    server = await buildServer(vessels)

    const response = await inject(server, 'format=csv')

    expect(response.statusCode).toBe(200)
    expect(response.payload.split('\r\n')).toHaveLength(20_002)
  }, 30_000)
})
