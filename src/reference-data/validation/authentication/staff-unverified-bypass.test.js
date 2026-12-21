/* global fetchMock */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

import { config } from '#/config.js'
import { createEntraMetadataResolver } from './entra-metadata-resolver.js'
import { createEntraTokenAuthenticator } from './entra-token-authenticator.js'
import { createTenantTokenAuthenticator } from './tenant-token-authenticator.js'
import {
  STAFF_AUTH_BYPASS_FALLBACK_ACTOR_ID,
  isStaffAuthBypassActive
} from './staff-auth-bypass.js'

// fetchMock is set globally by .vite/setup-files.js (vitest-fetch-mock).

const USER_ISSUER = 'https://login.example.com/user-tenant/v2.0'
const STAFF_ISSUER = 'https://staff.example.com/staff-tenant/v2.0'
const USER_AUDIENCE = 'api://reference-data-service'
const STAFF_AUDIENCE = 'api://reference-data-service-staff'

const originalEnvironment = config.get('cdpEnvironment')
let bypassActive

function buildMetadataResolver(host) {
  return createEntraMetadataResolver({
    metadataUrl: `https://${host}/.well-known/openid-configuration`,
    requestTimeoutMs: 200,
    metadataRefreshIntervalSeconds: 3600,
    minimumRefreshIntervalSeconds: 60
  })
}

function buildAuthenticator() {
  const tenant = (kind, issuer, audience, host, rolesClaim) => ({
    kind,
    issuer,
    authenticator: createEntraTokenAuthenticator({
      issuer,
      audience,
      allowedAlgorithms: ['RS256'],
      identifierClaim: 'oid',
      rolesClaim,
      metadataResolver: buildMetadataResolver(host),
      isUnverifiedBypassActive: () => bypassActive
    })
  })
  return createTenantTokenAuthenticator({
    tenants: [
      tenant('user', USER_ISSUER, USER_AUDIENCE, 'login.example.com', null),
      tenant(
        'staff',
        STAFF_ISSUER,
        STAFF_AUDIENCE,
        'staff.example.com',
        'roles'
      )
    ]
  })
}

// Signed with a key that no tenant publishes, so it can never verify.
async function forgeToken({
  issuer = STAFF_ISSUER,
  audience = 'api://some-other-api',
  expiresIn = '-1h',
  claims = { oid: 'forged-actor', roles: ['ReferenceDataAdmin'] }
} = {}) {
  const { privateKey } = await generateKeyPair('RS256')
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'unknown' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime(expiresIn)
    .sign(privateKey)
}

const authenticate = (authenticator, token) =>
  authenticator.authenticate({
    authorizationHeader: token === undefined ? undefined : `Bearer ${token}`,
    correlationId: 'corr-1'
  })

beforeEach(() => {
  bypassActive = true
  fetchMock.resetMocks()
})

describe('staff unverified bypass (staff issuer)', () => {
  test('accepts an expired, wrongly-signed, wrong-audience token and returns its roles', async () => {
    const outcome = await authenticate(buildAuthenticator(), await forgeToken())
    expect(outcome.authenticated).toBe(true)
    expect(outcome.actor).toEqual({
      actorId: 'forged-actor',
      kind: 'staff',
      permissions: [],
      tokenRoles: ['ReferenceDataAdmin']
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('does not require an identifier claim', async () => {
    const outcome = await authenticate(
      buildAuthenticator(),
      await forgeToken({ claims: { roles: ['ReferenceDataAdmin'] } })
    )
    expect(outcome.actor.actorId).toBe(STAFF_AUTH_BYPASS_FALLBACK_ACTOR_ID)
  })

  test.each([
    ['missing', {}],
    ['empty', { roles: [] }],
    ['not an array', { roles: 'ReferenceDataAdmin' }],
    ['only invalid entries', { roles: [1, '', null] }]
  ])('rejects a token whose roles claim is %s', async (_label, claims) => {
    const outcome = await authenticate(
      buildAuthenticator(),
      await forgeToken({ claims })
    )
    expect(outcome.authenticated).toBe(false)
  })

  test.each([undefined, '', 'not-a-jwt', 'a.b.c'])(
    'rejects a missing or malformed token (%s)',
    async (token) => {
      const outcome = await authenticate(buildAuthenticator(), token)
      expect(outcome.authenticated).toBe(false)
    }
  )

  test('still rejects an unknown issuer', async () => {
    const outcome = await authenticate(
      buildAuthenticator(),
      await forgeToken({ issuer: 'https://evil.example.com/v2.0' })
    )
    expect(outcome.authenticated).toBe(false)
  })

  test('verifies normally when the bypass is inactive', async () => {
    bypassActive = false
    fetchMock.mockReject(new Error('metadata unavailable'))
    const outcome = await authenticate(buildAuthenticator(), await forgeToken())
    expect(outcome.authenticated).toBe(false)
    expect(fetchMock).toHaveBeenCalled()
  })
})

describe('staff unverified bypass (external-user issuer)', () => {
  test('never applies: a forged token with staff roles is fully verified and rejected', async () => {
    fetchMock.mockReject(new Error('metadata unavailable'))
    const outcome = await authenticate(
      buildAuthenticator(),
      await forgeToken({ issuer: USER_ISSUER, audience: USER_AUDIENCE })
    )
    expect(outcome.authenticated).toBe(false)
    expect(fetchMock).toHaveBeenCalled()
  })

  test('accepts a genuinely signed token that has no roles claim', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256', {
      extractable: true
    })
    const jwk = {
      ...(await exportJWK(publicKey)),
      kid: 'k1',
      use: 'sig',
      alg: 'RS256'
    }
    fetchMock.mockResponse(async (request) =>
      request.url.endsWith('openid-configuration')
        ? JSON.stringify({ jwks_uri: 'https://login.example.com/keys' })
        : JSON.stringify({ keys: [jwk] })
    )
    const token = await new SignJWT({ oid: 'external-1' })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(USER_ISSUER)
      .setAudience(USER_AUDIENCE)
      .setExpirationTime('1h')
      .sign(privateKey)

    const outcome = await authenticate(buildAuthenticator(), token)
    expect(outcome.authenticated).toBe(true)
    expect(outcome.actor.kind).toBe('user')
    expect(outcome.actor.tokenRoles).toBeUndefined()
  })
})

describe('isStaffAuthBypassActive', () => {
  afterEach(() => {
    config.set('staffAuthBypassEnabled', false)
    config.set('cdpEnvironment', originalEnvironment)
  })

  test('is disabled by default', () => {
    expect(config.get('staffAuthBypassEnabled')).toBe(false)
    expect(isStaffAuthBypassActive()).toBe(false)
  })

  test.each(['local', 'dev'])('activates in %s when enabled', (environment) => {
    config.set('staffAuthBypassEnabled', true)
    config.set('cdpEnvironment', environment)
    expect(isStaffAuthBypassActive()).toBe(true)
  })

  test.each(['prod', 'test', 'perf-test', 'ext-test', 'management'])(
    'never activates in %s even when enabled',
    (environment) => {
      config.set('staffAuthBypassEnabled', true)
      config.set('cdpEnvironment', environment)
      expect(isStaffAuthBypassActive()).toBe(false)
    }
  )
})
