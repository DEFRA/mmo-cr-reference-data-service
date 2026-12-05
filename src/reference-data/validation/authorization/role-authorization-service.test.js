import { describe, expect, test, vi } from 'vitest'

vi.mock('#/common/helpers/observability/metrics.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    recordCounter: vi.fn(),
    recordDuration: vi.fn(),
    recordGauge: vi.fn()
  }
})

import { createRoleAuthorizationService } from './role-authorization-service.js'
import { createRoleDefinitionsCache } from './role-definitions-cache.js'
import { createUserRoleCache } from './user-role-cache.js'

const DEFINITIONS = new Map([
  ['data-admin', ['reference-data.upload']],
  ['read-only', ['reference-data.read']]
])

function fakeClient({
  roleDefinitionsResult = { ok: true, definitionsByRoleId: DEFINITIONS },
  userRolesResult = { ok: true, roles: ['data-admin'] }
} = {}) {
  return {
    getRoleDefinitions: vi.fn().mockResolvedValue(roleDefinitionsResult),
    getUserRoles: vi.fn().mockResolvedValue(userRolesResult)
  }
}

function service({
  client = fakeClient(),
  roleDefinitionsCache = createRoleDefinitionsCache({ ttlSeconds: 300 }),
  userRoleCache = createUserRoleCache({ ttlSeconds: 300, maximumEntries: 10 }),
  onFailure
} = {}) {
  return createRoleAuthorizationService({
    client,
    roleDefinitionsCache,
    userRoleCache,
    onFailure
  })
}

describe('#authorizeRole allow/deny', () => {
  test('authorises an actor who holds the required role', async () => {
    const result = await service().authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin',
      correlationId: 'corr-1'
    })

    expect(result).toEqual({ authorised: true, correlationId: 'corr-1' })
  })

  test('denies an actor who does not hold the required role', async () => {
    const client = fakeClient({ userRolesResult: { ok: true, roles: [] } })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('denies an unknown user with no assigned roles and no default role', async () => {
    const client = fakeClient({ userRolesResult: { ok: true, roles: [] } })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'unknown-user',
        requiredRoleId: 'read-only'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('denies when the required role does not exist in the definitions catalogue', async () => {
    await expect(
      service().authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'not-a-real-role'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('requires both an actorId and a requiredRoleId', async () => {
    await expect(
      service().authorizeRole({ requiredRoleId: 'data-admin' })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
    await expect(
      service().authorizeRole({ actorId: 'user-1' })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('caller-supplied role information is never used; only the resolved User Profile Service roles decide the outcome', async () => {
    const client = fakeClient({ userRolesResult: { ok: true, roles: [] } })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin',
        // Not part of the function's accepted contract, but asserts the
        // dependency call (not caller input) determines the outcome.
        roles: ['data-admin']
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
    expect(client.getUserRoles).toHaveBeenCalledWith(
      expect.objectContaining({ entraObjectId: 'user-1' })
    )
  })
})

describe('#authorizeRole dependency failure and 503 mapping', () => {
  test('throws authorization_service_unavailable when definitions cannot be resolved and no cache exists', async () => {
    const client = fakeClient({
      roleDefinitionsResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      })
    ).rejects.toThrow(
      expect.objectContaining({ code: 'authorization_service_unavailable' })
    )
  })

  test('throws authorization_service_unavailable when user roles cannot be resolved and no cache exists', async () => {
    const client = fakeClient({
      userRolesResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      })
    ).rejects.toThrow(
      expect.objectContaining({ code: 'authorization_service_unavailable' })
    )
  })

  test('falls back to a stale-but-within-grace definitions cache entry when a refresh fails', async () => {
    let currentTime = 1_000_000
    const roleDefinitionsCache = createRoleDefinitionsCache({
      ttlSeconds: 300,
      maximumStaleSeconds: 900,
      now: () => currentTime
    })
    roleDefinitionsCache.set(DEFINITIONS)
    currentTime += 301 * 1000 // stale but within grace

    const client = fakeClient({
      roleDefinitionsResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    const result = await service({
      client,
      roleDefinitionsCache
    }).authorizeRole({ actorId: 'user-1', requiredRoleId: 'data-admin' })

    expect(result).toEqual({ authorised: true, correlationId: undefined })
    expect(client.getRoleDefinitions).toHaveBeenCalledTimes(1)
  })

  test('does not use a definitions cache entry beyond its staleness grace period', async () => {
    let currentTime = 1_000_000
    const roleDefinitionsCache = createRoleDefinitionsCache({
      ttlSeconds: 300,
      maximumStaleSeconds: 900,
      now: () => currentTime
    })
    roleDefinitionsCache.set(DEFINITIONS)
    currentTime += (300 + 900 + 1) * 1000 // past TTL + grace

    const client = fakeClient({
      roleDefinitionsResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    await expect(
      service({ client, roleDefinitionsCache }).authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      })
    ).rejects.toThrow(
      expect.objectContaining({ code: 'authorization_service_unavailable' })
    )
  })

  test('does not fall back to an expired user-role cache entry after a refresh failure', async () => {
    let currentTime = 1_000_000
    const userRoleCache = createUserRoleCache({
      ttlSeconds: 300,
      maximumEntries: 10,
      now: () => currentTime
    })
    userRoleCache.set('user-1', ['data-admin'])
    currentTime += 301 * 1000 // expired, no grace for user roles

    const client = fakeClient({
      userRolesResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    await expect(
      service({ client, userRoleCache }).authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      })
    ).rejects.toThrow(
      expect.objectContaining({ code: 'authorization_service_unavailable' })
    )
  })

  test('reports a safe, structured failure without exposing dependency bodies or identity credentials', async () => {
    const onFailure = vi.fn()
    const client = fakeClient({
      roleDefinitionsResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    await expect(
      service({ client, onFailure }).authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin',
        correlationId: 'corr-9'
      })
    ).rejects.toThrow()

    expect(onFailure).toHaveBeenCalledWith({
      stage: 'role-definitions',
      code: 'unavailable',
      correlationId: 'corr-9'
    })
  })
})

describe('#authorizeRole caching behaviour', () => {
  test('a cached, fresh definitions entry avoids a repeated live call', async () => {
    const roleDefinitionsCache = createRoleDefinitionsCache({
      ttlSeconds: 300
    })
    roleDefinitionsCache.set(DEFINITIONS)
    const client = fakeClient()

    await service({ client, roleDefinitionsCache }).authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin'
    })

    expect(client.getRoleDefinitions).not.toHaveBeenCalled()
  })

  test('a cached, fresh user-role entry avoids a repeated live call', async () => {
    const userRoleCache = createUserRoleCache({
      ttlSeconds: 300,
      maximumEntries: 10
    })
    userRoleCache.set('user-1', ['data-admin'])
    const client = fakeClient()

    await service({ client, userRoleCache }).authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin'
    })

    expect(client.getUserRoles).not.toHaveBeenCalled()
  })

  test('a successful live fetch replaces the cache for subsequent calls', async () => {
    const roleDefinitionsCache = createRoleDefinitionsCache({
      ttlSeconds: 300
    })
    const client = fakeClient()
    const authService = service({ client, roleDefinitionsCache })

    await authService.authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin'
    })
    await authService.authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin'
    })

    expect(client.getRoleDefinitions).toHaveBeenCalledTimes(1)
  })

  test('concurrent calls for the same user deduplicate the live user-roles fetch', async () => {
    const client = fakeClient()
    const authService = service({ client })

    await Promise.all([
      authService.authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      }),
      authService.authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      })
    ])

    expect(client.getUserRoles).toHaveBeenCalledTimes(1)
  })

  test('concurrent calls deduplicate the live role-definitions fetch', async () => {
    const client = fakeClient()
    const authService = service({ client })

    await Promise.all([
      authService.authorizeRole({
        actorId: 'user-1',
        requiredRoleId: 'data-admin'
      }),
      authService.authorizeRole({
        actorId: 'user-2',
        requiredRoleId: 'data-admin'
      })
    ])

    expect(client.getRoleDefinitions).toHaveBeenCalledTimes(1)
  })

  test('does not replace a valid cached definitions entry with a malformed refresh result', async () => {
    const roleDefinitionsCache = createRoleDefinitionsCache({
      ttlSeconds: 0,
      maximumStaleSeconds: 900
    })
    roleDefinitionsCache.set(DEFINITIONS)
    const client = fakeClient({
      roleDefinitionsResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    await service({ client, roleDefinitionsCache }).authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin'
    })

    expect(roleDefinitionsCache.get().definitionsByRoleId).toBe(DEFINITIONS)
  })
})

describe('#authorizeRole cache metrics', () => {
  test('records a cache miss then a cache hit for role-definitions and user-roles', async () => {
    const { recordCounter } =
      await import('#/common/helpers/observability/metrics.js')
    recordCounter.mockClear()
    const authService = service()

    await authService.authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin'
    })
    await authService.authorizeRole({
      actorId: 'user-1',
      requiredRoleId: 'data-admin'
    })

    expect(recordCounter).toHaveBeenCalledWith(
      'reference_data_role_definitions_cache_lookups_total',
      1,
      { result: 'miss' }
    )
    expect(recordCounter).toHaveBeenCalledWith(
      'reference_data_role_definitions_cache_lookups_total',
      1,
      { result: 'hit' }
    )
    expect(recordCounter).toHaveBeenCalledWith(
      'reference_data_user_role_cache_lookups_total',
      1,
      { result: 'miss' }
    )
    expect(recordCounter).toHaveBeenCalledWith(
      'reference_data_user_role_cache_lookups_total',
      1,
      { result: 'hit' }
    )
  })
})
