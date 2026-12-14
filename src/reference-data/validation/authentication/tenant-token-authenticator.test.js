/* global fetchMock */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

import { createEntraMetadataResolver } from './entra-metadata-resolver.js'
import { createEntraTokenAuthenticator } from './entra-token-authenticator.js'
import { createTenantTokenAuthenticator } from './tenant-token-authenticator.js'

// fetchMock is set globally by .vite/setup-files.js (vitest-fetch-mock).

const TENANTS = {
  user: {
    issuer: 'https://login.example.com/user-tenant/v2.0',
    audience: 'api://reference-data-service',
    metadataUrl: 'https://login.example.com/user/.well-known/openid-config',
    jwksUrl: 'https://login.example.com/user/keys'
  },
  staff: {
    issuer: 'https://staff.example.com/staff-tenant/v2.0',
    audience: 'api://reference-data-service-staff',
    metadataUrl: 'https://staff.example.com/staff/.well-known/openid-config',
    jwksUrl: 'https://staff.example.com/staff/keys'
  }
}

async function createKeys(kid) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true
  })
  const jwk = await exportJWK(publicKey)
  return { privateKey, jwk: { ...jwk, kid, use: 'sig', alg: 'RS256' } }
}

function routeFetch(keysByKind) {
  fetchMock.mockResponse(async (request) => {
    for (const [kind, tenant] of Object.entries(TENANTS)) {
      if (request.url === tenant.metadataUrl) {
        return JSON.stringify({ jwks_uri: tenant.jwksUrl })
      }
      if (request.url === tenant.jwksUrl) {
        return JSON.stringify({ keys: [keysByKind[kind].jwk] })
      }
    }
    return { status: 404, body: 'not found' }
  })
}

function buildTenant(kind, onFailure) {
  const tenant = TENANTS[kind]
  return {
    kind,
    issuer: tenant.issuer,
    authenticator: createEntraTokenAuthenticator({
      issuer: tenant.issuer,
      audience: tenant.audience,
      allowedAlgorithms: ['RS256'],
      identifierClaim: 'oid',
      metadataResolver: createEntraMetadataResolver({
        metadataUrl: tenant.metadataUrl,
        requestTimeoutMs: 200,
        metadataRefreshIntervalSeconds: 3600,
        minimumRefreshIntervalSeconds: 60
      }),
      onFailure
    })
  }
}

async function sign({
  privateKey,
  kid,
  issuer,
  audience,
  alg = 'RS256',
  expiresIn = '1h',
  notBefore,
  claims = { oid: 'actor-1' }
}) {
  let builder = new SignJWT(claims)
    .setProtectedHeader({ alg, kid })
    .setIssuedAt()
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime(expiresIn)
  if (notBefore) {
    builder = builder.setNotBefore(notBefore)
  }
  return builder.sign(privateKey)
}

const bearer = (token) => `Bearer ${token}`

describe('#createTenantTokenAuthenticator', () => {
  let keys
  let onFailure
  let authenticator

  beforeEach(async () => {
    fetchMock.resetMocks()
    keys = {
      user: await createKeys('user-key'),
      staff: await createKeys('staff-key')
    }
    routeFetch(keys)
    onFailure = vi.fn()
    authenticator = createTenantTokenAuthenticator({
      tenants: [
        buildTenant('user', onFailure),
        buildTenant('staff', onFailure)
      ],
      onFailure
    })
  })

  const signFor = (kind, overrides = {}) =>
    sign({
      privateKey: keys[kind].privateKey,
      kid: `${kind}-key`,
      issuer: TENANTS[kind].issuer,
      audience: TENANTS[kind].audience,
      ...overrides
    })

  const authenticate = (token, correlationId = 'corr-1') =>
    authenticator.authenticate({
      authorizationHeader: token === undefined ? undefined : bearer(token),
      correlationId
    })

  test.each(['user', 'staff'])(
    'authenticates a valid %s tenant token and stamps the caller kind',
    async (kind) => {
      const outcome = await authenticate(await signFor(kind))

      expect(outcome.authenticated).toBe(true)
      expect(outcome.actor).toEqual({
        actorId: 'actor-1',
        permissions: [],
        kind
      })
      expect(outcome.correlationId).toBe('corr-1')
    }
  )

  test('never takes the caller kind from a token claim', async () => {
    const outcome = await authenticate(
      await signFor('user', { claims: { oid: 'actor-1', kind: 'staff' } })
    )

    expect(outcome.actor.kind).toBe('user')
  })

  describe('cross-tenant and unknown-issuer negatives', () => {
    test('rejects a token signed by the user tenant key that claims the staff issuer', async () => {
      const token = await sign({
        privateKey: keys.user.privateKey,
        kid: 'staff-key',
        issuer: TENANTS.staff.issuer,
        audience: TENANTS.staff.audience
      })

      const outcome = await authenticate(token)

      expect(outcome.authenticated).toBe(false)
      expect(outcome.failure.code).toBe('unauthorized')
    })

    test('rejects a user tenant token presented with the staff audience', async () => {
      const outcome = await authenticate(
        await signFor('user', { audience: TENANTS.staff.audience })
      )

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'audience' })
      )
    })

    test('rejects a staff tenant token presented with the user audience', async () => {
      const outcome = await authenticate(
        await signFor('staff', { audience: TENANTS.user.audience })
      )

      expect(outcome.authenticated).toBe(false)
    })

    test('rejects an unknown issuer without calling any tenant', async () => {
      const outcome = await authenticate(
        await signFor('user', { issuer: 'https://evil.example.com/v2.0' })
      )

      expect(outcome.authenticated).toBe(false)
      expect(outcome.failure.code).toBe('unauthorized')
      expect(onFailure).toHaveBeenCalledWith({
        stage: 'tenant-selection',
        reason: 'unknown-issuer',
        correlationId: 'corr-1'
      })
      expect(fetchMock).not.toHaveBeenCalled()
    })

    test('matches issuers exactly, not by prefix', async () => {
      const outcome = await authenticate(
        await signFor('user', { issuer: `${TENANTS.user.issuer}/extra` })
      )

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'unknown-issuer' })
      )
    })

    test('rejects a token with no issuer claim', async () => {
      const token = await new SignJWT({ oid: 'actor-1' })
        .setProtectedHeader({ alg: 'RS256', kid: 'user-key' })
        .setAudience(TENANTS.user.audience)
        .setExpirationTime('1h')
        .sign(keys.user.privateKey)

      const outcome = await authenticate(token)

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'unknown-issuer' })
      )
    })

    test('rejects a malformed token', async () => {
      const outcome = await authenticate('not-a-jwt')

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'malformed' })
      )
    })

    test('rejects a missing token', async () => {
      const outcome = await authenticate(undefined)

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'missing-token' })
      )
    })
  })

  describe.each(['user', 'staff'])('%s tenant verification', (kind) => {
    test('rejects an expired token', async () => {
      const outcome = await authenticate(
        await signFor(kind, { expiresIn: '-1h' })
      )

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'expired' })
      )
    })

    test('rejects a token that is not yet valid', async () => {
      const outcome = await authenticate(
        await signFor(kind, {
          notBefore: Math.floor(Date.now() / 1000) + 3600
        })
      )

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'not-before' })
      )
    })

    test('rejects a token signed by another tenant key', async () => {
      const other = kind === 'user' ? 'staff' : 'user'
      const outcome = await authenticate(
        await sign({
          privateKey: keys[other].privateKey,
          kid: `${kind}-key`,
          issuer: TENANTS[kind].issuer,
          audience: TENANTS[kind].audience
        })
      )

      expect(outcome.authenticated).toBe(false)
    })

    test('rejects a token using a disallowed algorithm', async () => {
      const { privateKey } = await generateKeyPair('ES256')
      const outcome = await authenticate(
        await sign({
          privateKey,
          kid: `${kind}-key`,
          alg: 'ES256',
          issuer: TENANTS[kind].issuer,
          audience: TENANTS[kind].audience
        })
      )

      expect(outcome.authenticated).toBe(false)
      expect(onFailure).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'algorithm' })
      )
    })
  })

  test('never reports the token or its claims to the failure hook', async () => {
    const token = await signFor('user', {
      issuer: 'https://evil.example.com/v2.0',
      claims: { oid: 'sensitive-actor-id' }
    })

    await authenticate(token)

    const reported = JSON.stringify(onFailure.mock.calls)
    expect(reported).not.toContain(token)
    expect(reported).not.toContain('sensitive-actor-id')
    expect(reported).not.toContain('evil.example.com')
  })

  test('with only the user tenant configured, staff tokens fail closed', async () => {
    const userOnly = createTenantTokenAuthenticator({
      tenants: [buildTenant('user', onFailure)],
      onFailure
    })

    const outcome = await userOnly.authenticate({
      authorizationHeader: bearer(await signFor('staff')),
      correlationId: 'corr-2'
    })

    expect(outcome.authenticated).toBe(false)
    expect(onFailure).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'unknown-issuer' })
    )
  })

  test('with no tenant configured, every token fails closed', async () => {
    const none = createTenantTokenAuthenticator({ tenants: [], onFailure })

    const outcome = await none.authenticate({
      authorizationHeader: bearer(await signFor('user')),
      correlationId: 'corr-3'
    })

    expect(outcome.authenticated).toBe(false)
  })

  test('refuses two tenants that share an issuer', () => {
    expect(() =>
      createTenantTokenAuthenticator({
        tenants: [
          buildTenant('user'),
          { ...buildTenant('staff'), issuer: TENANTS.user.issuer }
        ]
      })
    ).toThrow(/unique issuer/)
  })
})
