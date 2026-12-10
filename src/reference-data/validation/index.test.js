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
      'Entra token authentication stage failed: token-extraction (missing-token)'
    )
    expect(logger.info).not.toHaveBeenCalled()
  })

  test('logs each successful stage and the failure detail for an unavailable metadata endpoint', async () => {
    await security.tokenAuthenticator.authenticate({
      authorizationHeader: 'Bearer some.jwt.token',
      correlationId: 'corr-2'
    })

    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      {
        event: 'reference_data.authentication_stage_succeeded',
        stage: 'token-extraction',
        outcome: 'success',
        correlationId: 'corr-2'
      },
      'Entra token authentication stage succeeded: token-extraction'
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
