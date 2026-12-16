/* global fetchMock */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

import {
  createEntraTokenAuthenticator,
  extractBearerToken
} from './entra-token-authenticator.js'
import { createEntraMetadataResolver } from './entra-metadata-resolver.js'

// fetchMock is set globally by .vite/setup-files.js (vitest-fetch-mock).

const ISSUER = 'https://login.example.com/tenant-id/v2.0'
const AUDIENCE = 'api://reference-data-service'
const IDENTIFIER_CLAIM = 'oid'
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

function mockDiscovery(jwks) {
  fetchMock.mockResponseOnce(JSON.stringify({ jwks_uri: JWKS_URL }))
  fetchMock.mockResponseOnce(JSON.stringify({ keys: jwks }))
}

function buildAuthenticator({
  allowedAlgorithms = ['RS256'],
  rolesClaim,
  onFailure,
  onSuccess
} = {}) {
  const metadataResolver = createEntraMetadataResolver({
    metadataUrl: METADATA_URL,
    requestTimeoutMs: 200,
    metadataRefreshIntervalSeconds: 3600,
    minimumRefreshIntervalSeconds: 60
  })
  return createEntraTokenAuthenticator({
    issuer: ISSUER,
    audience: AUDIENCE,
    allowedAlgorithms,
    identifierClaim: IDENTIFIER_CLAIM,
    rolesClaim,
    metadataResolver,
    onFailure,
    onSuccess
  })
}

async function signToken({
  privateKey,
  kid,
  alg = 'RS256',
  issuer = ISSUER,
  audience = AUDIENCE,
  claims = { oid: 'user-object-id-1' },
  expiresIn = '1h',
  notBefore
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

beforeEach(() => {
  fetchMock.resetMocks()
})

describe('#extractBearerToken', () => {
  test('returns null for a missing header', () => {
    expect(extractBearerToken(undefined)).toBeNull()
  })

  test('returns null for a non-Bearer scheme', () => {
    expect(extractBearerToken('Basic dXNlcjpwYXNz')).toBeNull()
  })

  test('returns null for an empty Bearer credential', () => {
    expect(extractBearerToken('Bearer ')).toBeNull()
  })

  test('returns the token for a well-formed Bearer header', () => {
    expect(extractBearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi')
  })
})

describe('#createEntraTokenAuthenticator construction', () => {
  test('constructing the authenticator performs no network request', () => {
    buildAuthenticator()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('can be used in place of the existing authentication-client contract', () => {
    const authenticator = buildAuthenticator()
    expect(typeof authenticator.authenticate).toBe('function')
    expect(typeof authenticator.authorize).toBe('function')
  })
})

describe('#createEntraTokenAuthenticator credential extraction failures', () => {
  test('fails closed on a missing Authorization header with no network call', async () => {
    const authenticator = buildAuthenticator()
    const outcome = await authenticator.authenticate({ correlationId: 'c-1' })
    expect(outcome.authenticated).toBe(false)
    expect(outcome.failure.code).toBe('unauthorized')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('fails closed on a non-Bearer scheme with no network call', async () => {
    const authenticator = buildAuthenticator()
    const outcome = await authenticator.authenticate({
      authorizationHeader: 'Basic dXNlcjpwYXNz'
    })
    expect(outcome.authenticated).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('fails closed on an empty bearer token with no network call', async () => {
    const authenticator = buildAuthenticator()
    const outcome = await authenticator.authenticate({
      authorizationHeader: 'Bearer '
    })
    expect(outcome.authenticated).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('fails closed on a malformed (non-JWT) token', async () => {
    mockDiscovery([])
    const authenticator = buildAuthenticator()
    const outcome = await authenticator.authenticate({
      authorizationHeader: 'Bearer not-a-jwt'
    })
    expect(outcome.authenticated).toBe(false)
    expect(outcome.failure.code).toBe('unauthorized')
  })
})

describe('#createEntraTokenAuthenticator token roles', () => {
  async function authenticateWithClaims(claims, rolesClaim) {
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const token = await signToken({ privateKey, kid: jwk.kid, claims })
    return buildAuthenticator({ rolesClaim }).authenticate({
      authorizationHeader: `Bearer ${token}`
    })
  }

  test('reports roles-claim success with a role count only', async () => {
    const onSuccess = vi.fn()
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      claims: { oid: 'staff-1', roles: ['Admin', 'Observer'] }
    })

    await buildAuthenticator({ rolesClaim: 'roles', onSuccess }).authenticate({
      authorizationHeader: `Bearer ${token}`,
      correlationId: 'c-9'
    })

    expect(onSuccess).toHaveBeenCalledWith({
      stage: 'roles-claim',
      roleCount: 2,
      correlationId: 'c-9'
    })
  })

  test.each([
    ['missing-claim', {}],
    ['invalid-claim-type', { roles: 'Admin' }]
  ])('reports roles-claim failure %s', async (reason, extra) => {
    const onFailure = vi.fn()
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      claims: { oid: 'staff-1', ...extra }
    })

    await buildAuthenticator({ rolesClaim: 'roles', onFailure }).authenticate({
      authorizationHeader: `Bearer ${token}`
    })

    expect(onFailure).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'roles-claim', reason })
    )
  })

  test('reports discarded role entries by count without role values', async () => {
    const onFailure = vi.fn()
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      claims: { oid: 'staff-1', roles: ['Admin', '', 7] }
    })

    await buildAuthenticator({ rolesClaim: 'roles', onFailure }).authenticate({
      authorizationHeader: `Bearer ${token}`
    })

    expect(onFailure).toHaveBeenCalledWith({
      stage: 'roles-claim',
      reason: 'entries-discarded',
      roleCount: 1,
      discardedCount: 2,
      correlationId: undefined
    })
  })

  test('reads roles from the configured claim', async () => {
    const outcome = await authenticateWithClaims(
      { oid: 'staff-1', roles: ['Admin', 'Observer'] },
      'roles'
    )
    expect(outcome.actor.tokenRoles).toEqual(['Admin', 'Observer'])
  })

  test('never reads roles when no roles claim is configured', async () => {
    const outcome = await authenticateWithClaims(
      { oid: 'user-1', roles: ['Admin'] },
      null
    )
    expect(outcome.actor).toEqual({ actorId: 'user-1', permissions: [] })
  })

  test.each([
    ['absent', {}],
    ['a string', { roles: 'Admin' }],
    ['an object', { roles: { Admin: true } }]
  ])('yields no roles when the claim is %s', async (_label, extra) => {
    const outcome = await authenticateWithClaims(
      { oid: 'staff-1', ...extra },
      'roles'
    )
    expect(outcome.actor.tokenRoles).toEqual([])
  })

  test('drops non-string and empty role entries', async () => {
    const outcome = await authenticateWithClaims(
      { oid: 'staff-1', roles: ['Admin', '', 7, null] },
      'roles'
    )
    expect(outcome.actor.tokenRoles).toEqual(['Admin'])
  })
})

describe('#createEntraTokenAuthenticator token validation', () => {
  test('authenticates a valid token and extracts the stable identifier', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const authenticator = buildAuthenticator()
    const token = await signToken({ privateKey, kid: jwk.kid })

    const outcome = await authenticator.authenticate({
      authorizationHeader: `Bearer ${token}`,
      correlationId: 'c-2'
    })

    expect(outcome).toEqual({
      authenticated: true,
      actor: { actorId: 'user-object-id-1', permissions: [] },
      correlationId: 'c-2'
    })
  })

  test('rejects a token with a forged signature', async () => {
    const { jwk } = await createSigningMaterial()
    const forged = await createSigningMaterial(jwk.kid) // different private key, same kid
    const token = await signToken({
      privateKey: forged.privateKey,
      kid: jwk.kid
    })

    const onFailureCalls = []
    const outcome = await buildAuthenticatorAndAuthenticate({
      jwk,
      token,
      onFailure: (d) => onFailureCalls.push(d)
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('signature')
  })

  test('rejects an unsigned (alg=none) token', async () => {
    const { jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const authenticator = buildAuthenticator()

    const unsignedToken = `${Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' })
    ).toString('base64url')}.${Buffer.from(
      JSON.stringify({ oid: 'user-object-id-1', iss: ISSUER, aud: AUDIENCE })
    ).toString('base64url')}.`

    const outcome = await authenticator.authenticate({
      authorizationHeader: `Bearer ${unsignedToken}`
    })
    expect(outcome.authenticated).toBe(false)
  })

  test('rejects a token signed with an algorithm outside the allowlist', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256', {
      extractable: true
    })
    const jwk = await exportJWK(publicKey)
    jwk.kid = 'key-es256'
    jwk.use = 'sig'
    jwk.alg = 'ES256'
    mockDiscovery([jwk])
    const authenticator = buildAuthenticator({ allowedAlgorithms: ['RS256'] })
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      alg: 'ES256'
    })

    const outcome = await authenticator.authenticate({
      authorizationHeader: `Bearer ${token}`
    })
    expect(outcome.authenticated).toBe(false)
  })

  test('rejects a token with the wrong issuer', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      issuer: 'https://attacker.example/tenant/v2.0'
    })

    const onFailureCalls = []
    const outcome = await buildAuthenticatorAndAuthenticate({
      jwk,
      token,
      onFailure: (d) => onFailureCalls.push(d)
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('issuer')
  })

  test('rejects a token with the wrong audience', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      audience: 'api://some-other-service'
    })

    const onFailureCalls = []
    const outcome = await buildAuthenticatorAndAuthenticate({
      jwk,
      token,
      onFailure: (d) => onFailureCalls.push(d)
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('audience')
  })

  test('rejects an expired token', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      expiresIn: '-1h'
    })

    const onFailureCalls = []
    const outcome = await buildAuthenticatorAndAuthenticate({
      jwk,
      token,
      onFailure: (d) => onFailureCalls.push(d)
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('expired')
  })

  test('rejects a not-yet-valid token', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      notBefore: '1h'
    })

    const onFailureCalls = []
    const outcome = await buildAuthenticatorAndAuthenticate({
      jwk,
      token,
      onFailure: (d) => onFailureCalls.push(d)
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('not-before')
  })

  test('rejects a token missing the stable identifier claim', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({ privateKey, kid: jwk.kid, claims: {} })

    const onFailureCalls = []
    const outcome = await buildAuthenticatorAndAuthenticate({
      jwk,
      token,
      onFailure: (d) => onFailureCalls.push(d)
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('missing-identifier')
  })

  test('rejects a token with a malformed (non-string) stable identifier claim', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      claims: { oid: 12345 }
    })

    const onFailureCalls = []
    const outcome = await buildAuthenticatorAndAuthenticate({
      jwk,
      token,
      onFailure: (d) => onFailureCalls.push(d)
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('missing-identifier')
  })

  test('ignores a caller-supplied identity claim and derives actorId only from the validated token', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      claims: { oid: 'real-user-id', actorId: 'attacker-supplied-id' }
    })
    mockDiscovery([jwk])
    const authenticator = buildAuthenticator()

    const outcome = await authenticator.authenticate({
      authorizationHeader: `Bearer ${token}`
    })
    expect(outcome.actor.actorId).toBe('real-user-id')
  })

  test('rejects a token signed with an unresolvable (unknown) signing key', async () => {
    const { privateKey, jwk } = await createSigningMaterial('key-unused')
    const unrelated = await createSigningMaterial('key-other')
    mockDiscovery([unrelated.jwk]) // published key set never contains "key-unused"
    const token = await signToken({ privateKey, kid: jwk.kid })

    const onFailureCalls = []
    const authenticator = buildAuthenticator({
      onFailure: (d) => onFailureCalls.push(d)
    })
    const outcome = await authenticator.authenticate({
      authorizationHeader: `Bearer ${token}`
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0].reason).toBe('unknown-key')
  })

  test('fails closed when the OIDC metadata document is unavailable', async () => {
    fetchMock.mockResponseOnce('', { status: 503 })
    const { privateKey, jwk } = await createSigningMaterial()
    const token = await signToken({ privateKey, kid: jwk.kid })

    const onFailureCalls = []
    const authenticator = buildAuthenticator({
      onFailure: (d) => onFailureCalls.push(d)
    })
    const outcome = await authenticator.authenticate({
      authorizationHeader: `Bearer ${token}`
    })
    expect(outcome.authenticated).toBe(false)
    expect(onFailureCalls[0]).toEqual({
      stage: 'metadata-resolution',
      reason: 'metadata-unavailable',
      detail: 'http-503',
      correlationId: undefined
    })
  })

  test('reports the failing stage for a token verification failure', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      issuer: 'https://attacker.example'
    })

    const onFailure = vi.fn()
    const onSuccess = vi.fn()
    await buildAuthenticator({ onFailure, onSuccess }).authenticate({
      authorizationHeader: `Bearer ${token}`,
      correlationId: 'corr-1'
    })

    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      stage: 'token-verification',
      reason: 'issuer',
      correlationId: 'corr-1'
    })
    expect(onSuccess.mock.calls.map(([event]) => event.stage)).toEqual([
      'token-extraction',
      'metadata-resolution'
    ])
  })

  test('reports every stage as successful, in order, for a valid token', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const token = await signToken({ privateKey, kid: jwk.kid })

    const onFailure = vi.fn()
    const onSuccess = vi.fn()
    const outcome = await buildAuthenticator({
      onFailure,
      onSuccess
    }).authenticate({
      authorizationHeader: `Bearer ${token}`,
      correlationId: 'corr-2'
    })

    expect(outcome.authenticated).toBe(true)
    expect(onFailure).not.toHaveBeenCalled()
    expect(onSuccess.mock.calls.map(([event]) => event)).toEqual([
      { stage: 'token-extraction', correlationId: 'corr-2' },
      { stage: 'metadata-resolution', correlationId: 'corr-2' },
      { stage: 'token-verification', correlationId: 'corr-2' },
      { stage: 'identifier-claim', correlationId: 'corr-2' }
    ])
  })

  async function buildAuthenticatorAndAuthenticate({ jwk, token, onFailure }) {
    mockDiscovery([jwk])
    const authenticator = buildAuthenticator({ onFailure })
    return authenticator.authenticate({
      authorizationHeader: `Bearer ${token}`
    })
  }
})

describe('#createEntraTokenAuthenticator safe failure behaviour', () => {
  test('never exposes validation internals in the public failure outcome', async () => {
    const { privateKey, jwk } = await createSigningMaterial()
    mockDiscovery([jwk])
    const authenticator = buildAuthenticator()
    const token = await signToken({
      privateKey,
      kid: jwk.kid,
      issuer: 'https://attacker.example'
    })

    const outcome = await authenticator.authenticate({
      authorizationHeader: `Bearer ${token}`
    })
    expect(Object.keys(outcome.failure)).toEqual(['code', 'message'])
    expect(outcome.failure.message).not.toMatch(/iss|issuer|claim|jwt/i)
  })

  test('does not invoke onFailure or jwtVerify work beyond what is necessary after extraction fails', async () => {
    const calls = []
    const authenticator = buildAuthenticator({
      onFailure: (details) => calls.push(details)
    })
    await authenticator.authenticate({ authorizationHeader: 'Bearer ' })
    expect(calls).toEqual([
      {
        stage: 'token-extraction',
        reason: 'missing-token',
        correlationId: undefined
      }
    ])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
