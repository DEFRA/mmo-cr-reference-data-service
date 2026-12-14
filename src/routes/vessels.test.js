import { describe, expect, test } from 'vitest'

import { createInMemoryDataStore } from '#/reference-data/in-memory-store/in-memory-data-store.js'
import { createCollectionQueryService } from '#/reference-data/query/collection-query-service.js'
import { vesselsQueryConfiguration } from '#/reference-data/query/vessels-query-configuration.js'
import { createCollectionRouteController } from '#/reference-data/controller/collection-route-controller.js'
import {
  createStubSecurity,
  buildCollectionRouteTestServer,
  registerServerTeardown,
  injectAuthenticatedGet
} from '#/routes/route-test-helpers.js'

const COLLECTION_PATH = '/__test/vessels'
const ITEM_PATH = '/__test/vessels/{id}'
const VESSEL_ID = '11111111-1111-4111-8111-111111111111'

async function buildTestServer() {
  const store = createInMemoryDataStore()
  store.setCollection(
    'vessels',
    {
      items: [
        {
          id: VESSEL_ID,
          name: 'Achilles',
          namePln: 'ACHILLES PH1234',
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
          activeTo: null
        }
      ]
    },
    { collectionId: 'c1', schemaVersion: '1.0', version: 'v1' }
  )
  store.setCollection(
    'ports',
    { items: [{ code: 'GBPLY', name: 'Plymouth' }] },
    { collectionId: 'p1', schemaVersion: '1.0', version: 'pv1' }
  )
  const query = createCollectionQueryService({ store })
  const { collectionHandler, itemHandler } = createCollectionRouteController({
    config: vesselsQueryConfiguration,
    query,
    security: createStubSecurity()
  })

  return buildCollectionRouteTestServer({
    collectionPath: COLLECTION_PATH,
    itemPath: ITEM_PATH,
    collectionHandler,
    itemHandler
  })
}

describe('#vesselsRoute', () => {
  let server

  registerServerTeardown(() => server)

  test('returns the canonical vessel collection', async () => {
    server = await buildTestServer()
    const response = await injectAuthenticatedGet(server, COLLECTION_PATH)
    expect(response.statusCode).toBe(200)
    const body = JSON.parse(response.payload)
    expect(body.items).toHaveLength(1)
    expect(body.view).toBe('canonical')
  })

  test('returns the enriched vessel record', async () => {
    server = await buildTestServer()
    const response = await injectAuthenticatedGet(server, COLLECTION_PATH)
    const [vessel] = JSON.parse(response.payload).items

    expect(vessel).toMatchObject({
      id: VESSEL_ID,
      administration: 'England',
      adminPort: { code: 'GBPLY', name: 'Plymouth' },
      pln: 'PH1234',
      cfr: 'GBR000A1234',
      displayName: 'ACHILLES PH1234',
      identifiers: { mmsi: '232001234' }
    })
  })

  test.each(['mobile', 'canonical', 'anything'])(
    'view=%s returns the same items as no view, with no 400',
    async (view) => {
      server = await buildTestServer()
      const baseline = await injectAuthenticatedGet(server, COLLECTION_PATH)
      const withView = await injectAuthenticatedGet(
        server,
        `${COLLECTION_PATH}?view=${view}`
      )
      const item = await injectAuthenticatedGet(
        server,
        `/__test/vessels/${VESSEL_ID}?view=${view}`
      )

      expect(withView.statusCode).toBe(200)
      expect(JSON.parse(withView.payload).items).toEqual(
        JSON.parse(baseline.payload).items
      )
      expect(JSON.parse(item.payload)).toEqual(
        JSON.parse(baseline.payload).items[0]
      )
    }
  )

  test('searches by name', async () => {
    server = await buildTestServer()
    const response = await server.inject({
      method: 'GET',
      url: `${COLLECTION_PATH}?query=achilles`,
      headers: { authorization: 'Bearer read-token' }
    })
    expect(JSON.parse(response.payload).items).toHaveLength(1)
  })

  test('returns a vessel by GUID', async () => {
    server = await buildTestServer()
    const response = await server.inject({
      method: 'GET',
      url: `/__test/vessels/${VESSEL_ID}`,
      headers: { authorization: 'Bearer read-token' }
    })
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.payload).id).toBe(VESSEL_ID)
  })

  test('unknown GUID returns 404', async () => {
    server = await buildTestServer()
    const response = await server.inject({
      method: 'GET',
      url: '/__test/vessels/99999999-9999-4999-8999-999999999999',
      headers: { authorization: 'Bearer read-token' }
    })
    expect(response.statusCode).toBe(404)
  })

  test('invalid GUID returns 400', async () => {
    server = await buildTestServer()
    const response = await server.inject({
      method: 'GET',
      url: '/__test/vessels/not-a-guid',
      headers: { authorization: 'Bearer read-token' }
    })
    expect(response.statusCode).toBe(400)
  })

  test('missing token returns 401', async () => {
    server = await buildTestServer()
    const response = await server.inject({
      method: 'GET',
      url: COLLECTION_PATH
    })
    expect(response.statusCode).toBe(401)
  })

  test('filters with repeated administration and status parameters', async () => {
    server = await buildTestServer()
    const response = await injectAuthenticatedGet(
      server,
      `${COLLECTION_PATH}?administration=England&administration=Wales&status=active&name=ach&adminPort=plym&limit=10`
    )
    const body = JSON.parse(response.payload)
    expect(response.statusCode).toBe(200)
    expect(body.total).toBe(1)
    expect(body.limit).toBe(10)
    expect(body).not.toHaveProperty('unresolvedIds')
  })

  test('returns unresolvedIds when ids is supplied', async () => {
    server = await buildTestServer()
    const unknown = '99999999-9999-4999-8999-999999999999'
    const response = await injectAuthenticatedGet(
      server,
      `${COLLECTION_PATH}?ids=${VESSEL_ID},${unknown}`
    )
    const body = JSON.parse(response.payload)
    expect(body.items).toHaveLength(1)
    expect(body.unresolvedIds).toEqual([unknown])
  })

  test('rejects an invalid administration with the invalid_request envelope', async () => {
    server = await buildTestServer()
    const response = await injectAuthenticatedGet(
      server,
      `${COLLECTION_PATH}?administration=Jersey`
    )
    expect(response.statusCode).toBe(400)
    const { error } = JSON.parse(response.payload)
    expect(error.code).toBe('invalid_request')
    expect(error.message).toMatch(/administration/)
  })
})
