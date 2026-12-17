import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { traceHandler } from './trace-handler.js'

const context = (request, overrides = {}) => ({
  journey: 'AUTHORIZATION',
  entity: 'READ-ACCESS',
  fn: 'requireReadAccess',
  request,
  ...overrides
})

const makeRequest = () => ({
  logger: {
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    isLevelEnabled: () => true
  }
})

describe('#traceHandler', () => {
  test('returns the result and logs SUCCESS at debug', async () => {
    const request = makeRequest()

    await expect(traceHandler(context(request), () => 42)).resolves.toBe(42)

    expect(request.logger.debug).toHaveBeenCalledWith(
      '[AUTHORIZATION][READ-ACCESS][requireReadAccess][SUCCESS]'
    )
  })

  test('logs an expected 4xx service error at warn with only its code, and rethrows the same error', async () => {
    const request = makeRequest()
    const denial = Object.assign(new Error('nope'), {
      code: SERVICE_ERROR_CODES.FORBIDDEN
    })

    await expect(
      traceHandler(context(request, { failureMessage: 'DENIED' }), () => {
        throw denial
      })
    ).rejects.toBe(denial)

    expect(request.logger.warn).toHaveBeenCalledWith(
      '[AUTHORIZATION][READ-ACCESS][requireReadAccess][DENIED][{"errorCode":"forbidden"}]'
    )
    expect(request.logger.error).not.toHaveBeenCalled()
  })

  test.each([
    ['an unknown error without a code', new Error('boom')],
    [
      'a 5xx service error',
      Object.assign(new Error('down'), {
        code: SERVICE_ERROR_CODES.AUTHORIZATION_SERVICE_UNAVAILABLE
      })
    ],
    ['an unrecognised code', Object.assign(new Error('x'), { code: 'EFAIL' })]
  ])('logs %s at error', async (_label, error) => {
    const request = makeRequest()

    await expect(
      traceHandler(context(request), () => {
        throw error
      })
    ).rejects.toBe(error)

    expect(request.logger.error).toHaveBeenCalledTimes(1)
    expect(request.logger.warn).not.toHaveBeenCalled()
  })

  test('masks personal data in the logged error message', async () => {
    const request = makeRequest()
    const error = new Error('failed for jane@example.com')

    await expect(
      traceHandler(context(request), () => {
        throw error
      })
    ).rejects.toBe(error)

    const [{ err }, message] = request.logger.error.mock.calls[0]
    expect(err.message).not.toContain('jane@example.com')
    expect(message).not.toContain('jane@example.com')
    expect(error.message).toBe('failed for jane@example.com')
  })

  test('logs a denial once when nested handlers rethrow the same error', async () => {
    const request = makeRequest()
    const denial = Object.assign(new Error('nope'), {
      code: SERVICE_ERROR_CODES.UNAUTHORIZED
    })

    await expect(
      traceHandler(context(request, { fn: 'collectionHandler' }), () =>
        traceHandler(context(request, { failureMessage: 'DENIED' }), () => {
          throw denial
        })
      )
    ).rejects.toBe(denial)

    expect(request.logger.warn).toHaveBeenCalledTimes(1)
  })

  test('tolerates a missing request and an error without a prototype', async () => {
    await expect(
      traceHandler(context(undefined), () => {
        throw Object.assign(Object.create(null), { plain: true })
      })
    ).rejects.toMatchObject({ plain: true })
  })
})
