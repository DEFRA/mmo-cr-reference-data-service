import { describe, expect, test } from 'vitest'

import { createInMemoryDataStore } from '#/reference-data/in-memory-store/in-memory-data-store.js'
import { createCollectionQueryService } from './collection-query-service.js'
import { vesselsQueryConfiguration } from './vessels-query-configuration.js'

function vessel(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Achilles',
    namePln: null,
    identifiers: {
      cfr: 'GBR000A1234',
      uvi: null,
      mmsi: '232001234',
      ircs: 'MABC7',
      externalMark: 'PH1234',
      registrationNumber: 'PH1234'
    },
    administration: 'England',
    adminPort: { code: 'GBPLY' },
    typeCode: 'FISHING',
    registrationCountryCode: 'GBR',
    lengthOverallMetres: 8.74,
    status: 'active',
    activeFrom: '2015-03-17',
    activeTo: null,
    ...overrides
  }
}

function createService(vessels, ports = [{ code: 'GBPLY', name: 'Plymouth' }]) {
  const store = createInMemoryDataStore()
  if (ports) {
    store.setCollection(
      'ports',
      { items: ports },
      { collectionId: 'p1', schemaVersion: '1.0', version: 'pv1' }
    )
  }
  store.setCollection(
    'vessels',
    { items: vessels },
    { collectionId: 'c1', schemaVersion: '1.0', version: 'v1' }
  )
  return createCollectionQueryService({ store })
}

describe('#vesselsQueryConfiguration', () => {
  test('retrieves the full collection', () => {
    const service = createService([vessel()])
    const result = service.queryCollection(vesselsQueryConfiguration, {})
    expect(result.totalCount).toBe(1)
  })

  test('finds a vessel by GUID', () => {
    const service = createService([vessel()])
    const result = service.getItemById(
      vesselsQueryConfiguration,
      '11111111-1111-4111-8111-111111111111',
      {}
    )
    expect(result.item.name).toBe('Achilles')
  })

  test('search by name', () => {
    const service = createService([
      vessel(),
      vessel({ id: '22222222-2222-4222-8222-222222222222', name: 'Beta' })
    ])
    const result = service.queryCollection(vesselsQueryConfiguration, {
      query: 'achil'
    })
    expect(result.items).toHaveLength(1)
  })

  test('exact CFR filter is case-insensitive', () => {
    const service = createService([vessel()])
    const result = service.queryCollection(vesselsQueryConfiguration, {
      cfr: 'gbr000a1234'
    })
    expect(result.items).toHaveLength(1)
  })

  test('exact MMSI filter is case-sensitive/exact', () => {
    const service = createService([vessel()])
    const result = service.queryCollection(vesselsQueryConfiguration, {
      mmsi: '232001234'
    })
    expect(result.items).toHaveLength(1)
  })

  test('excludes inactive vessels by default', () => {
    const service = createService([vessel({ status: 'inactive' })])
    const result = service.queryCollection(vesselsQueryConfiguration, {})
    expect(result.totalCount).toBe(0)
  })

  test('includeInactive=true includes inactive vessels', () => {
    const service = createService([vessel({ status: 'inactive' })])
    const result = service.queryCollection(vesselsQueryConfiguration, {
      includeInactive: 'true'
    })
    expect(result.totalCount).toBe(1)
  })

  describe('single representation (RD-2)', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const expected = {
      ...vessel(),
      adminPort: { code: 'GBPLY', name: 'Plymouth' },
      pln: 'PH1234',
      cfr: 'GBR000A1234',
      displayName: 'Achilles PH1234'
    }

    test('list and item return the same enriched record', () => {
      const service = createService([vessel()])

      expect(
        service.queryCollection(vesselsQueryConfiguration, {}).items[0]
      ).toEqual(expected)
      expect(
        service.getItemById(vesselsQueryConfiguration, id, {}).item
      ).toEqual(expected)
    })

    test.each(['mobile', 'canonical', 'anything', ''])(
      'view=%j returns the same items as no view',
      (view) => {
        const service = createService([vessel()])
        const baseline = service.queryCollection(vesselsQueryConfiguration, {})
        const result = service.queryCollection(vesselsQueryConfiguration, {
          view
        })
        const item = service.getItemById(vesselsQueryConfiguration, id, {
          view
        })

        expect(result.items).toEqual(baseline.items)
        expect(item.item).toEqual(expected)
        expect(result.view).toBe(view)
      }
    )

    test('a repeated view parameter is ignored rather than rejected', () => {
      const service = createService([vessel()])
      const result = service.queryCollection(vesselsQueryConfiguration, {
        view: ['mobile', 'x']
      })

      expect(result.view).toBe('canonical')
      expect(result.items[0]).toEqual(expected)
    })

    test('resolves adminPort.name null when ports are unloaded or the code is gone', () => {
      for (const ports of [null, [{ code: 'OTHER', name: 'Other' }]]) {
        const service = createService([vessel()], ports)
        expect(
          service.queryCollection(vesselsQueryConfiguration, {}).items[0]
            .adminPort
        ).toEqual({ code: 'GBPLY', name: null })
      }
    })

    test('does not alter the stored collection or leak helper fields', () => {
      const service = createService([vessel()])
      service.queryCollection(vesselsQueryConfiguration, {})
      const again = service.queryCollection(vesselsQueryConfiguration, {})

      expect(Object.keys(again.items[0]).sort()).toEqual(
        Object.keys(expected).sort()
      )
    })

    test('keeps the deterministic ETag mechanism', () => {
      const service = createService([vessel()])
      const first = service.queryCollection(vesselsQueryConfiguration, {})
      const second = service.queryCollection(vesselsQueryConfiguration, {})
      const filtered = service.queryCollection(vesselsQueryConfiguration, {
        query: 'achil'
      })

      expect(first.etag).toBe(second.etag)
      expect(filtered.etag).not.toBe(first.etag)
    })
  })

  test('sorting by lengthOverallMetres', () => {
    const service = createService([
      vessel({
        id: '11111111-1111-4111-8111-111111111111',
        lengthOverallMetres: 12
      }),
      vessel({
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Beta',
        lengthOverallMetres: 5
      })
    ])
    const result = service.queryCollection(vesselsQueryConfiguration, {
      sort: 'lengthOverallMetres'
    })
    expect(result.items.map((v) => v.lengthOverallMetres)).toEqual([5, 12])
  })

  test('sorting by namePln, cfr, externalMark, and registrationNumber', () => {
    const service = createService([
      vessel({
        id: '11111111-1111-4111-8111-111111111111',
        namePln: 'PZ100',
        identifiers: {
          ...vessel().identifiers,
          cfr: 'GBR000B2222',
          externalMark: 'ZZ999',
          registrationNumber: 'ZZ999'
        }
      }),
      vessel({
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Beta',
        namePln: 'AB1',
        identifiers: {
          ...vessel().identifiers,
          cfr: 'GBR000A1111',
          externalMark: 'AA111',
          registrationNumber: 'AA111'
        }
      })
    ])

    expect(
      service
        .queryCollection(vesselsQueryConfiguration, { sort: 'namePln' })
        .items.map((v) => v.namePln)
    ).toEqual(['AB1', 'PZ100'])

    expect(
      service
        .queryCollection(vesselsQueryConfiguration, { sort: 'cfr' })
        .items.map((v) => v.identifiers.cfr)
    ).toEqual(['GBR000A1111', 'GBR000B2222'])

    expect(
      service
        .queryCollection(vesselsQueryConfiguration, { sort: 'externalMark' })
        .items.map((v) => v.identifiers.externalMark)
    ).toEqual(['AA111', 'ZZ999'])

    expect(
      service
        .queryCollection(vesselsQueryConfiguration, {
          sort: 'registrationNumber'
        })
        .items.map((v) => v.identifiers.registrationNumber)
    ).toEqual(['AA111', 'ZZ999'])
  })
})
