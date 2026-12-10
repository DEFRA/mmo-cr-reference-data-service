/* global fetchMock */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

vi.mock('#/common/helpers/observability/metrics.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    recordCounter: vi.fn(),
    recordDuration: vi.fn(),
    recordGauge: vi.fn()
  }
})

import { createEntraMetadataResolver } from './entra-metadata-resolver.js'

// fetchMock is set globally by .vite/setup-files.js (vitest-fetch-mock).

const METADATA_URL =
  'https://login.example.com/.well-known/openid-configuration'
const JWKS_URL = 'https://login.example.com/discovery/keys'

async function createSigningMaterial(kid = 'key-1') {
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true
  })
  const jwk = await exportJWK(publicKey)
  jwk.kid = kid
  jwk.use = 'sig'
  jwk.alg = 'RS256'
  return { privateKey, jwk }
}

function mockMetadataDocument() {
  fetchMock.mockResponseOnce(JSON.stringify({ jwks_uri: JWKS_URL }))
}

function mockJwksDocument(keys) {
  fetchMock.mockResponseOnce(JSON.stringify({ keys }))
}

beforeEach(() => {
  fetchMock.resetMocks()
})

describe('#createEntraMetadataResolver construction', () => {
  test('constructing the resolver performs no network request', () => {
    createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 3600,
      minimumRefreshIntervalSeconds: 60
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('#createEntraMetadataResolver metadata document handling', () => {
  test('rejects a non-OK metadata response', async () => {
    fetchMock.mockResponseOnce('', { status: 503 })
    const resolver = createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 3600,
      minimumRefreshIntervalSeconds: 60
    })
    await expect(resolver.getKeyResolver()).rejects.toThrow(/status 503/)
  })

  test.each([
    [
      'a non-OK response',
      () => fetchMock.mockResponseOnce('', { status: 503 }),
      'http-503'
    ],
    [
      'a network failure',
      () => fetchMock.mockRejectOnce(new Error('boom')),
      'network-error'
    ],
    [
      'a timeout',
      () =>
        fetchMock.mockRejectOnce(
          Object.assign(new Error('aborted'), { name: 'AbortError' })
        ),
      'timeout'
    ],
    [
      'a non-JSON body',
      () => fetchMock.mockResponseOnce('not json'),
      'invalid-response'
    ],
    [
      'a missing jwks_uri',
      () => fetchMock.mockResponseOnce(JSON.stringify({})),
      'missing-jwks-uri'
    ]
  ])(
    'categorises %s with a safe failure detail',
    async (_name, arrange, detail) => {
      arrange()
      const resolver = createEntraMetadataResolver({
        metadataUrl: METADATA_URL,
        requestTimeoutMs: 100,
        metadataRefreshIntervalSeconds: 3600,
        minimumRefreshIntervalSeconds: 60
      })

      await expect(resolver.getKeyResolver()).rejects.toMatchObject({ detail })
    }
  )

  test('rejects a metadata document missing jwks_uri', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ issuer: 'https://login.example.com' })
    )
    const resolver = createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 3600,
      minimumRefreshIntervalSeconds: 60
    })
    await expect(resolver.getKeyResolver()).rejects.toThrow(/jwks_uri/)
  })
})

describe('#createEntraMetadataResolver signing-key caching and rotation', () => {
  test('reuses the cached metadata document and JWKS resolver within the cache window', async () => {
    const { jwk, privateKey } = await createSigningMaterial()
    mockMetadataDocument()
    mockJwksDocument([jwk])

    let currentTime = 0
    const resolver = createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 3600,
      minimumRefreshIntervalSeconds: 60,
      now: () => currentTime
    })

    const keyResolver1 = await resolver.getKeyResolver()
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey)
    await keyResolver1(
      JSON.parse(Buffer.from(token.split('.')[0], 'base64url')),
      {}
    )

    expect(fetchMock).toHaveBeenCalledTimes(2) // metadata + jwks

    currentTime += 1000 // still well within the cache window
    const keyResolver2 = await resolver.getKeyResolver()
    expect(keyResolver2).toBe(keyResolver1)
    expect(fetchMock).toHaveBeenCalledTimes(2) // no additional network calls
  })

  test('refreshes the metadata document once the cache window elapses', async () => {
    mockMetadataDocument()

    let currentTime = 0
    const resolver = createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 10,
      minimumRefreshIntervalSeconds: 1,
      now: () => currentTime
    })

    await resolver.getKeyResolver()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    mockMetadataDocument()
    currentTime += 11 * 1000 // past the 10-second refresh interval
    await resolver.getKeyResolver()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  test('supports signing-key rollover by re-fetching the JWKS for an unknown kid', async () => {
    const first = await createSigningMaterial('key-1')
    const second = await createSigningMaterial('key-2')

    mockMetadataDocument()
    mockJwksDocument([first.jwk])

    const resolver = createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 3600,
      // A short cooldown so the test does not need to wait a long real interval
      // before the rotated key becomes reachable.
      minimumRefreshIntervalSeconds: 0
    })

    const keyResolver = await resolver.getKeyResolver()
    const rotatedToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: second.jwk.kid })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(second.privateKey)

    // First attempt: the cached JWKS only has `key-1`, triggering one controlled
    // refresh for the unmatched `kid` (`key-2`): metadata + initial JWKS fetch +
    // one rotation refetch.
    mockJwksDocument([first.jwk, second.jwk])
    const resolvedKey = await keyResolver(
      JSON.parse(Buffer.from(rotatedToken.split('.')[0], 'base64url')),
      {}
    )
    expect(resolvedKey).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('#createEntraMetadataResolver metadata refresh metrics', () => {
  test('records a success result for a successful metadata refresh', async () => {
    const { recordCounter } =
      await import('#/common/helpers/observability/metrics.js')
    recordCounter.mockClear()
    mockMetadataDocument()
    mockJwksDocument([])
    const resolver = createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 3600,
      minimumRefreshIntervalSeconds: 60
    })

    await resolver.getKeyResolver()

    expect(recordCounter).toHaveBeenCalledWith(
      'reference_data_entra_metadata_refresh_total',
      1,
      { result: 'success' }
    )
  })

  test('records a failure result for a non-OK metadata response', async () => {
    const { recordCounter } =
      await import('#/common/helpers/observability/metrics.js')
    recordCounter.mockClear()
    fetchMock.mockResponseOnce('', { status: 503 })
    const resolver = createEntraMetadataResolver({
      metadataUrl: METADATA_URL,
      requestTimeoutMs: 100,
      metadataRefreshIntervalSeconds: 3600,
      minimumRefreshIntervalSeconds: 60
    })

    await expect(resolver.getKeyResolver()).rejects.toThrow(/status 503/)

    expect(recordCounter).toHaveBeenCalledWith(
      'reference_data_entra_metadata_refresh_total',
      1,
      { result: 'failure' }
    )
  })
})
