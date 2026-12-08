import { describe, expect, test, vi } from 'vitest'

import { createManifestController } from './manifest-controller.js'

function createFakeToolkit() {
  const state = { payload: undefined, statusCode: undefined, headers: {} }
  const chain = {
    code: (statusCode) => {
      state.statusCode = statusCode
      return chain
    },
    header: (name, value) => {
      state.headers[name] = value
      return chain
    }
  }
  return {
    h: {
      response: (payload) => {
        state.payload = payload
        return chain
      }
    },
    state
  }
}

function createRequest({ authorization, ifNoneMatch, include } = {}) {
  return {
    app: { correlationId: 'test-correlation-id' },
    headers: {
      ...(authorization !== undefined ? { authorization } : {}),
      ...(ifNoneMatch !== undefined ? { 'if-none-match': ifNoneMatch } : {})
    },
    query: { include }
  }
}

const AUTHENTICATED_OUTCOME = {
  authenticated: true,
  actor: { actorId: 'actor-1', permissions: [] }
}

function createAuthorizedSecurity({
  authenticateResult = AUTHENTICATED_OUTCOME,
  authorizeRoleResult
} = {}) {
  return {
    tokenAuthenticator: {
      authenticate: vi.fn(async () => authenticateResult)
    },
    roleAuthorizationService: {
      authorizeRole:
        authorizeRoleResult ?? vi.fn(async () => ({ authorised: true }))
    }
  }
}

const MANIFEST_RESULT = {
  etag: '"sha256-abc"',
  body: {
    manifestId: 'm1',
    version: '1',
    generatedAt: '2026-01-01',
    datasets: []
  }
}

describe('#createManifestController', () => {
  test('returns 200 with body, ETag and Cache-Control on success', async () => {
    const security = createAuthorizedSecurity()
    const query = { getManifest: vi.fn(() => MANIFEST_RESULT) }
    const { handler } = createManifestController({
      query,
      security
    })
    const { h, state } = createFakeToolkit()

    await handler(createRequest({ authorization: 'Bearer good-token' }), h)

    expect(state.statusCode).toBe(200)
    expect(state.payload).toBe(MANIFEST_RESULT.body)
    expect(state.headers.ETag).toBe(MANIFEST_RESULT.etag)
    expect(state.headers['Cache-Control']).toMatch(/public/)
    expect(security.tokenAuthenticator.authenticate).toHaveBeenCalledWith({
      authorizationHeader: 'Bearer good-token',
      correlationId: 'test-correlation-id'
    })
    expect(
      security.roleAuthorizationService.authorizeRole
    ).toHaveBeenCalledWith({
      actorId: 'actor-1',
      requiredCapability: 'reference-data.read',
      correlationId: 'test-correlation-id'
    })
  })

  test('passes the include query parameter through to the Query Module', async () => {
    const security = createAuthorizedSecurity()
    const query = { getManifest: vi.fn(() => MANIFEST_RESULT) }
    const { handler } = createManifestController({
      query,
      security
    })
    const { h } = createFakeToolkit()

    await handler(
      createRequest({ authorization: 'Bearer good-token', include: 'ports' }),
      h
    )

    expect(query.getManifest).toHaveBeenCalledWith({ include: 'ports' })
  })

  test('returns 304 with no body when the ETag matches', async () => {
    const security = createAuthorizedSecurity()
    const query = { getManifest: vi.fn(() => MANIFEST_RESULT) }
    const { handler } = createManifestController({
      query,
      security
    })
    const { h, state } = createFakeToolkit()

    await handler(
      createRequest({
        authorization: 'Bearer good-token',
        ifNoneMatch: MANIFEST_RESULT.etag
      }),
      h
    )

    expect(state.statusCode).toBe(304)
    expect(state.payload).toBeUndefined()
    expect(state.headers.ETag).toBe(MANIFEST_RESULT.etag)
  })

  test('throws unauthorized when no bearer token is supplied', async () => {
    const security = createAuthorizedSecurity({
      authenticateResult: {
        authenticated: false,
        failure: {
          code: 'unauthorized',
          message: 'A bearer token is required.'
        }
      }
    })
    const query = { getManifest: vi.fn() }
    const { handler } = createManifestController({
      query,
      security
    })
    const { h } = createFakeToolkit()

    await expect(handler(createRequest(), h)).rejects.toMatchObject({
      code: 'unauthorized'
    })
    expect(query.getManifest).not.toHaveBeenCalled()
    expect(
      security.roleAuthorizationService.authorizeRole
    ).not.toHaveBeenCalled()
  })

  test('throws forbidden when the actor lacks the reference-data.read role', async () => {
    const security = createAuthorizedSecurity({
      authorizeRoleResult: vi.fn(async () => {
        throw Object.assign(new Error('forbidden'), { code: 'forbidden' })
      })
    })
    const query = { getManifest: vi.fn() }
    const { handler } = createManifestController({
      query,
      security
    })
    const { h } = createFakeToolkit()

    await expect(
      handler(createRequest({ authorization: 'Bearer good-token' }), h)
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(query.getManifest).not.toHaveBeenCalled()
  })

  test('passes a malformed authorization header through to the token authenticator unmodified', async () => {
    const security = createAuthorizedSecurity()
    const query = { getManifest: vi.fn(() => MANIFEST_RESULT) }
    const { handler } = createManifestController({
      query,
      security
    })
    const { h } = createFakeToolkit()

    await handler(createRequest({ authorization: 'Basic abc123' }), h)

    expect(security.tokenAuthenticator.authenticate).toHaveBeenCalledWith({
      authorizationHeader: 'Basic abc123',
      correlationId: 'test-correlation-id'
    })
  })

  test('propagates reference_data_unavailable from the Query Module', async () => {
    const security = createAuthorizedSecurity()
    const unavailableError = Object.assign(new Error('unavailable'), {
      code: 'reference_data_unavailable'
    })
    const query = {
      getManifest: vi.fn(() => {
        throw unavailableError
      })
    }
    const { handler } = createManifestController({
      query,
      security
    })
    const { h } = createFakeToolkit()

    await expect(
      handler(createRequest({ authorization: 'Bearer good-token' }), h)
    ).rejects.toBe(unavailableError)
  })
})
