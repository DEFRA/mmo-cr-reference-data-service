import { describe, expect, test } from 'vitest'

import { createInMemoryDataStore } from '#/reference-data/in-memory-store/in-memory-data-store.js'
import { createCollectionQueryService } from './collection-query-service.js'
import { vesselsQueryConfiguration } from './vessels-query-configuration.js'

const ID_A = '00000000-0000-4000-8000-00000000000a'
const ID_B = '00000000-0000-4000-8000-00000000000b'
const ID_C = '00000000-0000-4000-8000-00000000000c'
const ID_D = '00000000-0000-4000-8000-00000000000d'
const ID_E = '00000000-0000-4000-8000-00000000000e'
const UNKNOWN_1 = '99999999-9999-4999-8999-999999999991'
const UNKNOWN_2 = '99999999-9999-4999-8999-999999999992'

function vessel(id, overrides = {}) {
  const { pln = 'PZ45', ...rest } = overrides
  return {
    id,
    name: 'Achilles',
    namePln: null,
    identifiers: {
      cfr: null,
      uvi: null,
      mmsi: null,
      ircs: null,
      externalMark: pln,
      registrationNumber: pln
    },
    administration: 'England',
    adminPort: { code: 'GBPLY' },
    typeCode: 'FISHING',
    registrationCountryCode: 'GBR',
    lengthOverallMetres: 8,
    status: 'active',
    activeFrom: '2015-03-17',
    activeTo: null,
    ...rest
  }
}

const VESSELS = [
  vessel(ID_A, { name: 'Alpha Star', pln: 'PZ45' }),
  vessel(ID_B, {
    name: 'Bravo Wave',
    pln: 'CF12',
    administration: 'Wales',
    adminPort: { code: 'GBNQY' }
  }),
  vessel(ID_C, {
    name: 'Charlie Bay',
    pln: 'LK88',
    administration: 'Scotland',
    adminPort: null
  }),
  vessel(ID_D, {
    name: 'Delta Reef',
    pln: 'BF10',
    administration: 'Scotland',
    adminPort: { code: 'GBXXX' },
    status: 'decommissioned'
  }),
  vessel(ID_E, {
    name: 'Echo Tide',
    pln: 'SM7',
    administration: 'Wales',
    adminPort: { code: 'GBNQY' },
    status: 'inactive'
  })
]

const PORTS = [
  { code: 'GBPLY', name: 'Plymouth' },
  { code: 'GBNQY', name: 'Newquay' }
]

function createService(vessels = VESSELS) {
  const store = createInMemoryDataStore()
  store.setCollection(
    'ports',
    { items: PORTS },
    { collectionId: 'p1', schemaVersion: '1.0', version: 'pv1' }
  )
  store.setCollection(
    'vessels',
    { items: vessels },
    { collectionId: 'c1', schemaVersion: '1.0', version: 'v1' }
  )
  return createCollectionQueryService({ store })
}

function run(rawQuery) {
  return createService().queryCollection(vesselsQueryConfiguration, rawQuery)
}

function names(result) {
  return result.items.map((item) => item.name)
}

describe('#vessels admin query (RD-3)', () => {
  describe('filters', () => {
    test('name is a case-insensitive contains match', () => {
      expect(names(run({ name: 'STAR' }))).toEqual(['Alpha Star'])
      expect(names(run({ name: 'a' }))).toHaveLength(3)
    })

    test('pln is a case-insensitive exact match on the resolved PLN', () => {
      expect(names(run({ pln: 'pz45' }))).toEqual(['Alpha Star'])
      expect(run({ pln: 'pz4' }).items).toHaveLength(0)
    })

    test('pln falls back to the registration number when there is no external mark', () => {
      const service = createService([
        vessel(ID_A, {
          identifiers: {
            cfr: null,
            uvi: null,
            mmsi: null,
            ircs: null,
            externalMark: null,
            registrationNumber: 'RN99'
          }
        })
      ])
      const result = service.queryCollection(vesselsQueryConfiguration, {
        pln: 'rn99'
      })
      expect(result.items).toHaveLength(1)
    })

    test('adminPort matches the resolved name or the code, case-insensitively', () => {
      expect(names(run({ adminPort: 'plym' }))).toEqual(['Alpha Star'])
      expect(names(run({ adminPort: 'gbnqy' }))).toEqual(['Bravo Wave'])
      // Unresolved code is still matched by code.
      expect(names(run({ adminPort: 'xxx', includeInactive: 'true' }))).toEqual(
        ['Delta Reef']
      )
    })

    test('administration is repeatable with OR semantics', () => {
      expect(names(run({ administration: ['Wales', 'Scotland'] }))).toEqual([
        'Bravo Wave',
        'Charlie Bay'
      ])
      expect(names(run({ administration: 'Wales' }))).toEqual(['Bravo Wave'])
    })

    test('status is repeatable and overrides the default inactive exclusion', () => {
      expect(names(run({ status: 'inactive' }))).toEqual([
        'Delta Reef',
        'Echo Tide'
      ])
      expect(names(run({ status: ['active', 'inactive'] }))).toHaveLength(5)
      expect(names(run({ status: 'active' }))).toEqual([
        'Alpha Star',
        'Bravo Wave',
        'Charlie Bay'
      ])
    })

    test('status inactive matches any non-active status', () => {
      expect(run({ status: 'inactive' }).items.map((v) => v.status)).toEqual([
        'decommissioned',
        'inactive'
      ])
    })

    test('without status, inactive vessels stay excluded unless includeInactive=true', () => {
      expect(run({ name: 'e' }).totalCount).toBe(2)
      expect(run({ name: 'e', includeInactive: 'true' }).totalCount).toBe(4)
    })

    test('different parameters combine with AND (AC-3.3)', () => {
      const result = run({
        administration: ['Wales', 'Scotland'],
        status: 'active'
      })
      expect(names(result)).toEqual(['Bravo Wave', 'Charlie Bay'])
      expect(
        names(run({ administration: 'Wales', adminPort: 'newquay' }))
      ).toEqual(['Bravo Wave'])
      expect(
        run({ administration: 'England', adminPort: 'newquay' }).items
      ).toHaveLength(0)
    })

    test('free text composes with the new filters (AC-3.1)', () => {
      expect(names(run({ query: 'pz45' }))).toEqual(['Alpha Star'])
      expect(
        names(run({ query: 'pz45', administration: 'Wales' }))
      ).toHaveLength(0)
    })

    test.each([
      ['name', ''],
      ['name', '   '],
      ['name', 'x'.repeat(201)],
      ['name', ['a', 'b']],
      ['pln', ''],
      ['adminPort', 'x'.repeat(201)],
      ['administration', 'Jersey'],
      ['administration', ['Wales', 'Jersey']],
      ['administration', 'wales'],
      ['status', 'archived'],
      ['status', ['active', 'archived']]
    ])('rejects invalid %s value %j naming the parameter', (param, value) => {
      expect(() => run({ [param]: value })).toThrow(
        expect.objectContaining({ code: 'invalid_request' })
      )
      expect(() => run({ [param]: value })).toThrow(new RegExp(`^${param} `))
    })

    test('still rejects unsupported parameters', () => {
      expect(() => run({ regex: '.*' })).toThrow(
        expect.objectContaining({ code: 'invalid_request' })
      )
    })
  })

  describe('sorting', () => {
    test('sort=pln ascending and descending', () => {
      const asc = run({ sort: 'pln' })
      expect(asc.items.map((v) => v.pln)).toEqual(['CF12', 'LK88', 'PZ45'])
      const desc = run({ sort: '-pln' })
      expect(desc.items.map((v) => v.pln)).toEqual(['PZ45', 'LK88', 'CF12'])
    })

    test('sort=administration with ID tie-break', () => {
      const asc = run({ sort: 'administration', includeInactive: 'true' })
      expect(asc.items.map((v) => v.id)).toEqual([ID_A, ID_C, ID_D, ID_B, ID_E])
      const desc = run({ sort: '-administration', includeInactive: 'true' })
      // Ties keep the ascending ID order: direction applies only to the sort field.
      expect(desc.items.map((v) => v.id)).toEqual([
        ID_B,
        ID_E,
        ID_C,
        ID_D,
        ID_A
      ])
    })

    test('sort=adminPort orders by resolved port name, unresolved last', () => {
      const asc = run({ sort: 'adminPort', includeInactive: 'true' })
      expect(asc.items.map((v) => v.adminPort?.name ?? null)).toEqual([
        'Newquay',
        'Newquay',
        'Plymouth',
        null,
        null
      ])
      const desc = run({ sort: '-adminPort', status: ['active', 'inactive'] })
      expect(desc.items.map((v) => v.adminPort?.name ?? null)).toEqual([
        null,
        null,
        'Plymouth',
        'Newquay',
        'Newquay'
      ])
    })

    test('sort=status orders by status value', () => {
      const asc = run({ sort: 'status', status: ['active', 'inactive'] })
      expect(asc.items.map((v) => v.status)).toEqual([
        'active',
        'active',
        'active',
        'decommissioned',
        'inactive'
      ])
      const desc = run({ sort: '-status', status: ['active', 'inactive'] })
      expect(desc.items[0].status).toBe('inactive')
    })

    test('existing sort fields and default sort are preserved', () => {
      expect(names(run({ sort: '-name' }))).toEqual([
        'Charlie Bay',
        'Bravo Wave',
        'Alpha Star'
      ])
      expect(names(run({ limit: '10' }))).toEqual([
        'Alpha Star',
        'Bravo Wave',
        'Charlie Bay'
      ])
    })

    test('rejects an unsupported sort field', () => {
      expect(() => run({ sort: 'resolvedAdminPortName' })).toThrow(
        expect.objectContaining({ code: 'invalid_request' })
      )
    })
  })

  describe('pagination and totals', () => {
    test('total reflects all matches regardless of offset and limit (AC-3.4)', () => {
      const result = run({
        status: ['active', 'inactive'],
        limit: '2',
        offset: '2'
      })
      expect(result.totalCount).toBe(5)
      expect(result.items).toHaveLength(2)
      expect(result.offset).toBe(2)
      expect(result.limit).toBe(2)
    })

    test('a bare request stays unpaginated', () => {
      const result = run({})
      expect(result.isFullCollectionRequest).toBe(true)
      expect(result.limit).toBeUndefined()
    })
  })

  describe('ids and unresolvedIds', () => {
    test('reports valid-format ids that are not in the dataset (AC-3.5)', () => {
      const result = run({
        ids: [ID_A, UNKNOWN_1, ID_B, UNKNOWN_2].join(',')
      })
      expect(names(result)).toEqual(['Alpha Star', 'Bravo Wave'])
      expect(result.unresolvedIds).toEqual([UNKNOWN_1, UNKNOWN_2])
    })

    test('deduplicates ids and does not report inactive vessels as unresolved', () => {
      const result = run({ ids: `${ID_A},${ID_A},${ID_D},${UNKNOWN_1}` })
      expect(names(result)).toEqual(['Alpha Star'])
      expect(result.unresolvedIds).toEqual([UNKNOWN_1])
    })

    test('returns an empty unresolvedIds array when every id resolves', () => {
      expect(run({ ids: ID_A }).unresolvedIds).toEqual([])
    })

    test('omits unresolvedIds when ids is not supplied', () => {
      expect(run({ name: 'a' }).unresolvedIds).toBeUndefined()
    })

    test('resolves 50 ids of which 2 are unknown', () => {
      const vessels = Array.from({ length: 48 }, (_, index) =>
        vessel(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, {
          name: `V${index}`
        })
      )
      const ids = [...vessels.map((v) => v.id), UNKNOWN_1, UNKNOWN_2]
      const result = createService(vessels).queryCollection(
        vesselsQueryConfiguration,
        { ids: ids.join(',') }
      )
      expect(result.items).toHaveLength(48)
      expect(result.unresolvedIds).toEqual([UNKNOWN_1, UNKNOWN_2])
    })

    test('rejects more than 50 ids and malformed ids', () => {
      const many = Array.from({ length: 51 }, () => ID_A).join(',')
      expect(() => run({ ids: `${many},${ID_B}` })).toThrow(
        expect.objectContaining({ code: 'invalid_request' })
      )
      expect(() => run({ ids: 'not-a-guid' })).toThrow(
        expect.objectContaining({ code: 'invalid_request' })
      )
    })
  })

  describe('response safety and ETag', () => {
    test('no helper data leaks into projected items', () => {
      const [item] = run({ name: 'alpha' }).items
      expect(item).not.toHaveProperty('resolvedAdminPortName')
      expect(Object.keys(item).sort()).toEqual(
        [
          'id',
          'name',
          'namePln',
          'identifiers',
          'administration',
          'adminPort',
          'typeCode',
          'registrationCountryCode',
          'lengthOverallMetres',
          'status',
          'activeFrom',
          'activeTo',
          'pln',
          'cfr',
          'displayName'
        ].sort()
      )
    })

    test('ETag is stable for an identical request and varies with filters', () => {
      const first = run({ administration: ['Wales', 'Scotland'] })
      const again = run({ administration: ['Wales', 'Scotland'] })
      const other = run({ administration: 'Wales' })
      expect(first.etag).toBe(again.etag)
      expect(first.etag).not.toBe(other.etag)
      expect(run({ administration: ['Scotland', 'Wales'] }).etag).toBe(
        first.etag
      )
    })

    test('inactive vessel lookup by id is unchanged', () => {
      const result = createService().getItemById(
        vesselsQueryConfiguration,
        ID_D,
        {}
      )
      expect(result.item.status).toBe('decommissioned')
    })
  })
})
