import { beforeEach, describe, expect, test, vi } from 'vitest'

const { logger } = vi.hoisted(() => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

vi.mock('#/common/helpers/logging/logger.js', () => ({
  createLogger: () => logger
}))

vi.mock('./authentication/entra-metadata-resolver.js', () => ({
  createEntraMetadataResolver: () => ({
    getKeyResolver: () =>
      Promise.reject(Object.assign(new Error('x'), { detail: 'http-503' }))
  })
}))

const USER_ISSUER = 'https://login.example.com/user-tenant/v2.0'

// A structurally valid, unsigned JWT: enough for tenant selection, never verified.
function unsignedJwt(issuer) {
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'RS256' })}.${encode({ iss: issuer })}.signature`
}

vi.stubEnv('ENTRA_USER_ISSUER', USER_ISSUER)
vi.stubEnv('ENTRA_USER_AUDIENCE', 'api://reference-data-service')
vi.stubEnv(
  'ENTRA_USER_OIDC_METADATA_URL',
  'https://login.example.com/.well-known/openid-configuration'
)

const { security } = await import('./index.js')

beforeEach(() => {
  vi.clearAllMocks()
})

describe('#security authentication stage logging', () => {
  test('logs a failed stage with its reason when no bearer token is supplied', async () => {
    await security.tokenAuthenticator.authenticate({ correlationId: 'corr-1' })

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      {
        event: 'reference_data.authentication_stage_failed',
        stage: 'token-extraction',
        outcome: 'failure',
        reason: 'missing-token',
        detail: undefined,
        correlationId: 'corr-1'
      },
      '[AUTHENTICATION][ENTRA-TOKEN][onAuthenticationFailure][FAILURE][{"stage":"token-extraction","reason":"missing-token"}]'
    )
    expect(logger.info).not.toHaveBeenCalled()
  })

  test('logs each successful stage and the failure detail for an unavailable metadata endpoint', async () => {
    await security.tokenAuthenticator.authenticate({
      authorizationHeader: `Bearer ${unsignedJwt(USER_ISSUER)}`,
      correlationId: 'corr-2'
    })

    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      {
        event: 'reference_data.authentication_stage_succeeded',
        stage: 'token-extraction',
        outcome: 'success',
        correlationId: 'corr-2'
      },
      '[AUTHENTICATION][ENTRA-TOKEN][onAuthenticationSuccess][SUCCESS][{"stage":"token-extraction"}]'
    )
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        stage: 'metadata-resolution',
        reason: 'metadata-unavailable',
        detail: 'http-503'
      }),
      expect.stringContaining('metadata-resolution')
    )
  })

  test('logs an unknown issuer by category only, never its value', async () => {
    const result = await security.tokenAuthenticator.authenticate({
      authorizationHeader: `Bearer ${unsignedJwt('https://evil.example.com/v2.0')}`,
      correlationId: 'corr-3'
    })

    expect(result.authenticated).toBe(false)
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        stage: 'tenant-selection',
        reason: 'unknown-issuer',
        correlationId: 'corr-3'
      }),
      expect.stringContaining('unknown-issuer')
    )
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('evil.example')
  })

  test('rejects a staff-issued token while staff access is not configured', async () => {
    const result = await security.tokenAuthenticator.authenticate({
      authorizationHeader: `Bearer ${unsignedJwt('https://staff.example.com/staff-tenant/v2.0')}`,
      correlationId: 'corr-4'
    })

    expect(result.authenticated).toBe(false)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'unknown-issuer' }),
      expect.any(String)
    )
  })

  test('never logs the bearer token', async () => {
    await security.tokenAuthenticator.authenticate({
      authorizationHeader: 'Bearer super-secret-token'
    })

    const logged = JSON.stringify([
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls
    ])
    expect(logged).not.toContain('super-secret-token')
  })
})
