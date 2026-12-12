import { describe, expect, test } from 'vitest'

import { buildReferenceContext } from './build-reference-context.js'
import { createInMemoryDataStore } from '#/reference-data/in-memory-store/index.js'
import { DATASETS } from '#/common/domain/datasets.js'
import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'

const vesselsWithPort = { items: [{ adminPort: { code: 'GBPLY' } }] }

function storeWithPorts(items) {
  const store = createInMemoryDataStore()
  store.setCollection(
    DATASETS.PORTS,
    { dataset: DATASETS.PORTS, items },
    { collectionId: 'c', version: 'v' }
  )
  return store
}

describe('#buildReferenceContext', () => {
  test('returns the codes of every port, including inactive ones', () => {
    const store = storeWithPorts([
      { code: 'GBPLY', active: true },
      { code: 'GBOLD', active: false }
    ])

    const context = buildReferenceContext({
      dataset: DATASETS.VESSELS,
      collection: vesselsWithPort,
      store
    })

    expect([...context.activePortCodes].sort()).toEqual(['GBOLD', 'GBPLY'])
  })

  test('does nothing for datasets other than vessels', () => {
    expect(
      buildReferenceContext({
        dataset: DATASETS.GEARS,
        collection: vesselsWithPort,
        store: createInMemoryDataStore()
      })
    ).toBeUndefined()
  })

  test('does not need ports when no vessel references an admin port', () => {
    expect(
      buildReferenceContext({
        dataset: DATASETS.VESSELS,
        collection: { items: [{ adminPort: null }, {}] },
        store: createInMemoryDataStore()
      })
    ).toBeUndefined()
  })

  test('tolerates a non-collection payload', () => {
    expect(
      buildReferenceContext({
        dataset: DATASETS.VESSELS,
        collection: 'nope',
        store: createInMemoryDataStore()
      })
    ).toBeUndefined()
  })

  test('raises a retryable service error when ports are not loaded', () => {
    expect(() =>
      buildReferenceContext({
        dataset: DATASETS.VESSELS,
        collection: vesselsWithPort,
        store: createInMemoryDataStore()
      })
    ).toThrow(
      expect.objectContaining({
        code: SERVICE_ERROR_CODES.REFERENCE_DATA_UNAVAILABLE,
        retryable: true,
        dataset: DATASETS.VESSELS
      })
    )
  })
})
