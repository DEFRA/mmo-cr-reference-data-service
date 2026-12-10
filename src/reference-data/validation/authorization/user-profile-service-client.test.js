/* global fetchMock */
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('#/common/helpers/observability/metrics.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    recordCounter: vi.fn(),
    recordDuration: vi.fn(),
    recordGauge: vi.fn()
  }
})

import { createUserProfileServiceClient } from './user-profile-service-client.js'

// fetchMock is set globally by .vite/setup-files.js (vitest-fetch-mock).

beforeEach(() => {
  fetchMock.resetMocks()
})

function client(overrides = {}) {
  return createUserProfileServiceClient({
    userRolesUrlTemplate:
      'https://user-profile.example/users/{entraObjectId}/roles',
    roleDefinitionsUrl:
      'https://user-profile.example/roles-definitions/services/reference-data',
    serviceId: 'reference-data',
    timeoutMs: 100,
    ...overrides
  })
}

describe('#createUserProfileServiceClient construction', () => {
  test('constructing the client performs no network request', () => {
    client()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('#getUserRoles', () => {
  test('substitutes the entraObjectId placeholder and forwards the correlation id', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({
        schemaVersion: '1.0',
        definitionsVersion: '1',
        userId: 'user-1',
        roles: ['data-admin']
      })
    )

    const result = await client().getUserRoles({
      entraObjectId: 'user-1',
      correlationId: 'corr-1'
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, options] = fetchMock.mock.calls[0]
    expect(url).toBe('https://user-profile.example/users/user-1/roles')
    expect(options.headers['x-cdp-request-id']).toBe('corr-1')
    expect(result).toEqual({ ok: true, roles: ['data-admin'] })
  })

  test('an unknown user with an empty roles array is a valid, well-formed response', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({
        schemaVersion: '1.0',
        definitionsVersion: '1',
        userId: 'user-unknown',
        roles: []
      })
    )

    const result = await client().getUserRoles({
      entraObjectId: 'user-unknown'
    })

    expect(result).toEqual({ ok: true, roles: [] })
  })

  test('a missing entraObjectId fails closed without a network call', async () => {
    const result = await client().getUserRoles({})

    expect(result.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('missing configuration fails closed without a network call', async () => {
    const result = await client({
      userRolesUrlTemplate: null
    }).getUserRoles({ entraObjectId: 'user-1' })

    expect(result.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('a returned userId that does not match the request is rejected as malformed', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({
        schemaVersion: '1.0',
        definitionsVersion: '1',
        userId: 'a-different-user',
        roles: []
      })
    )

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result).toEqual({
      ok: false,
      code: 'unavailable',
      message: expect.any(String),
      reason: 'malformed-response'
    })
  })

  test('missing required fields are rejected as malformed', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ userId: 'user-1' }))

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result.ok).toBe(false)
  })

  test('a non-string entry in the roles array is rejected as malformed', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ userId: 'user-1', roles: [{ roleId: 'data-admin' }] })
    )

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result.ok).toBe(false)
  })

  test('a non-OK response is reported as unavailable with its status as the reason', async () => {
    fetchMock.mockResponseOnce('', { status: 500 })

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result).toEqual({
      ok: false,
      code: 'unavailable',
      message: expect.any(String),
      reason: 'http-500'
    })
  })

  test('a network failure is reported as unavailable with a network-error reason', async () => {
    fetchMock.mockRejectOnce(new Error('connection refused'))

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result).toMatchObject({ ok: false, reason: 'network-error' })
  })

  test('an aborted request is reported as unavailable with a timeout reason', async () => {
    fetchMock.mockRejectOnce(
      Object.assign(new Error('aborted'), { name: 'AbortError' })
    )

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result).toMatchObject({ ok: false, reason: 'timeout' })
  })

  test('a retryable status is retried up to retryCount times before failing', async () => {
    fetchMock
      .mockResponseOnce('', { status: 503 })
      .mockResponseOnce('', { status: 503 })

    const result = await client({
      retryCount: 1,
      retryDelayMs: 0
    }).getUserRoles({ entraObjectId: 'user-1' })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.ok).toBe(false)
  })

  test('succeeds when a retried attempt recovers from a retryable status', async () => {
    fetchMock.mockResponseOnce('', { status: 503 }).mockResponseOnce(
      JSON.stringify({
        schemaVersion: '1.0',
        definitionsVersion: '1',
        userId: 'user-1',
        roles: ['PH1--Skipper']
      })
    )

    const result = await client({
      retryCount: 2,
      retryDelayMs: 0
    }).getUserRoles({ entraObjectId: 'user-1' })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ ok: true, roles: ['PH1--Skipper'] })
  })

  test('a non-retryable status (e.g. 404) is not retried', async () => {
    fetchMock.mockResponseOnce('', { status: 404 })

    const result = await client({ retryCount: 2 }).getUserRoles({
      entraObjectId: 'user-1'
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.ok).toBe(false)
  })

  test('a request that times out is reported as unavailable', async () => {
    fetchMock.mockAbort()

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result.ok).toBe(false)
  })

  test('a non-JSON response body is reported as unavailable', async () => {
    fetchMock.mockResponseOnce('not-json{')

    const result = await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(result.ok).toBe(false)
  })
})

describe('#getRoleDefinitions', () => {
  const VALID_BODY = {
    schemaVersion: '1.0',
    definitionsVersion: '1',
    serviceId: 'reference-data',
    updatedAt: '2026-11-05T00:00:00Z',
    roles: [
      { roleId: 'data-admin', capabilityIds: ['reference-data.upload'] },
      { roleId: 'read-only', capabilityIds: ['reference-data.read'] }
    ]
  }

  test('a valid response maps to a roleId-keyed definitions map', async () => {
    fetchMock.mockResponseOnce(JSON.stringify(VALID_BODY))

    const result = await client().getRoleDefinitions({
      correlationId: 'corr-2'
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url] = fetchMock.mock.calls[0]
    expect(url).toBe(
      'https://user-profile.example/roles-definitions/services/reference-data'
    )
    expect(result.ok).toBe(true)
    expect(result.definitionsByRoleId.get('data-admin')).toEqual([
      'reference-data.upload'
    ])
    expect(result.definitionsByRoleId.get('read-only')).toEqual([
      'reference-data.read'
    ])
  })

  test('a mismatched serviceId is rejected as malformed', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({ ...VALID_BODY, serviceId: 'catch-recording' })
    )

    const result = await client().getRoleDefinitions({})

    expect(result.ok).toBe(false)
  })

  test('an empty roles array is rejected as malformed', async () => {
    fetchMock.mockResponseOnce(JSON.stringify({ ...VALID_BODY, roles: [] }))

    const result = await client().getRoleDefinitions({})

    expect(result.ok).toBe(false)
  })

  test('a malformed role definition (missing capabilityIds) is rejected', async () => {
    fetchMock.mockResponseOnce(
      JSON.stringify({
        ...VALID_BODY,
        roles: [{ roleId: 'data-admin' }]
      })
    )

    const result = await client().getRoleDefinitions({})

    expect(result.ok).toBe(false)
  })

  test('missing configuration fails closed without a network call', async () => {
    const result = await client({ serviceId: null }).getRoleDefinitions({})

    expect(result.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('a non-OK response is reported as unavailable', async () => {
    fetchMock.mockResponseOnce('', { status: 500 })

    const result = await client().getRoleDefinitions({})

    expect(result.ok).toBe(false)
  })
})

describe('#request metrics', () => {
  test('records duration and no failure for a successful user-roles request', async () => {
    const { recordCounter, recordDuration } =
      await import('#/common/helpers/observability/metrics.js')
    recordCounter.mockClear()
    recordDuration.mockClear()
    fetchMock.mockResponseOnce(
      JSON.stringify({
        schemaVersion: '1.0',
        definitionsVersion: '1',
        userId: 'user-1',
        roles: ['data-admin']
      })
    )

    await client().getUserRoles({ entraObjectId: 'user-1' })

    expect(recordDuration).toHaveBeenCalledWith(
      'reference_data_user_profile_service_request_duration_ms',
      expect.any(Number),
      { operation: 'user-roles' }
    )
    expect(recordCounter).not.toHaveBeenCalledWith(
      'reference_data_user_profile_service_failures_total',
      expect.anything(),
      expect.anything()
    )
  })

  test('records a failure count for an unreachable role-definitions request', async () => {
    const { recordCounter, recordDuration } =
      await import('#/common/helpers/observability/metrics.js')
    recordCounter.mockClear()
    recordDuration.mockClear()
    fetchMock.mockResponseOnce('', { status: 500 })

    await client().getRoleDefinitions({})

    expect(recordDuration).toHaveBeenCalledWith(
      'reference_data_user_profile_service_request_duration_ms',
      expect.any(Number),
      { operation: 'role-definitions' }
    )
    expect(recordCounter).toHaveBeenCalledWith(
      'reference_data_user_profile_service_failures_total',
      1,
      { operation: 'role-definitions' }
    )
  })

  test('does not record a request metric when configuration is missing', async () => {
    const { recordCounter, recordDuration } =
      await import('#/common/helpers/observability/metrics.js')
    recordCounter.mockClear()
    recordDuration.mockClear()

    await client({ serviceId: null }).getRoleDefinitions({})

    expect(recordDuration).not.toHaveBeenCalled()
    expect(recordCounter).not.toHaveBeenCalled()
  })
})
