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
  ['Skipper', ['reference-data.read', 'reference-data.upload']],
  ['Observer', ['reference-data.read']]
])

function fakeClient({
  roleDefinitionsResult = { ok: true, definitionsByRoleId: DEFINITIONS },
  userRolesResult = { ok: true, roles: ['PH1234--Skipper'] }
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
  onFailure,
  onSuccess
} = {}) {
  return createRoleAuthorizationService({
    client,
    roleDefinitionsCache,
    userRoleCache,
    onFailure,
    onSuccess
  })
}

describe('#authorizeRole allow/deny', () => {
  test('authorises an actor who holds the required capability', async () => {
    const result = await service().authorizeRole({
      actorId: 'user-1',
      requiredCapability: 'reference-data.upload',
      correlationId: 'corr-1'
    })

    expect(result).toEqual({ authorised: true, correlationId: 'corr-1' })
  })

  test('ignores the vessel prefix and grants the capability of the role name', async () => {
    const client = fakeClient({
      userRolesResult: { ok: true, roles: ['AB99--Observer'] }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.read'
      })
    ).resolves.toEqual({ authorised: true, correlationId: undefined })
  })

  test('denies a capability the role name does not grant, whatever the vessel', async () => {
    const client = fakeClient({
      userRolesResult: { ok: true, roles: ['PH1234--Observer'] }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('authorises when any one of several role entries grants the capability', async () => {
    const client = fakeClient({
      userRolesResult: {
        ok: true,
        roles: ['AB99--Unknown', 'PH1234--Observer', 'XY1--Skipper']
      }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload'
      })
    ).resolves.toEqual({ authorised: true, correlationId: undefined })
  })

  test.each([
    ['a bare role without a vessel prefix', 'Skipper'],
    ['an empty vessel part', '--Skipper'],
    ['an empty role part', 'PH1234--'],
    ['more than one separator', 'PH1234--Skipper--Extra'],
    ['an unknown role name', 'PH1234--Unknown']
  ])('grants nothing for %s', async (_label, entry) => {
    const client = fakeClient({
      userRolesResult: { ok: true, roles: [entry] }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.read'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('ignores a malformed entry but still honours a valid one', async () => {
    const client = fakeClient({
      userRolesResult: { ok: true, roles: ['Skipper', 'PH1234--Skipper'] }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload'
      })
    ).resolves.toEqual({ authorised: true, correlationId: undefined })
  })

  test('denies an actor who does not hold the required capability', async () => {
    const client = fakeClient({ userRolesResult: { ok: true, roles: [] } })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('denies an unknown user with no assigned roles and no default role', async () => {
    const client = fakeClient({ userRolesResult: { ok: true, roles: [] } })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'unknown-user',
        requiredCapability: 'reference-data.read'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('denies a capability that no catalogue role grants', async () => {
    await expect(
      service().authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.unknown'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
  })

  test('requires both an actorId and a requiredCapability', async () => {
    await expect(
      service().authorizeRole({ requiredCapability: 'reference-data.upload' })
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
        requiredCapability: 'reference-data.upload',
        // Not part of the function's accepted contract, but asserts the
        // dependency call (not caller input) determines the outcome.
        roles: ['PH1234--Skipper']
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))
    expect(client.getUserRoles).toHaveBeenCalledWith(
      expect.objectContaining({ entraObjectId: 'user-1' })
    )
  })
})

describe('#authorizeRole staff token roles', () => {
  test('authorises a staff actor from token roles without calling the User Profile Service for user roles', async () => {
    const client = fakeClient()

    const result = await service({ client }).authorizeRole({
      actorId: 'staff-1',
      actorKind: 'staff',
      tokenRoles: ['Skipper'],
      requiredCapability: 'reference-data.upload'
    })

    expect(result.authorised).toBe(true)
    expect(client.getUserRoles).not.toHaveBeenCalled()
  })

  test('reports token role validation counts without role names', async () => {
    const onSuccess = vi.fn()
    const onFailure = vi.fn()

    await service({ onSuccess, onFailure }).authorizeRole({
      actorId: 'staff-1',
      actorKind: 'staff',
      tokenRoles: ['Skipper', 'Unknown'],
      requiredCapability: 'reference-data.read'
    })

    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'token-role-validation',
        roleCount: 2,
        recognisedRoleCount: 1
      })
    )
    expect(onFailure).not.toHaveBeenCalled()
  })

  test('reports no-recognised-role and denies when no token role is in the catalogue', async () => {
    const onFailure = vi.fn()

    await expect(
      service({ onFailure }).authorizeRole({
        actorId: 'staff-1',
        actorKind: 'staff',
        tokenRoles: ['Unknown'],
        requiredCapability: 'reference-data.read'
      })
    ).rejects.toMatchObject({ code: 'forbidden' })

    expect(onFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'token-role-validation',
        reason: 'no-recognised-role',
        roleCount: 1,
        recognisedRoleCount: 0
      })
    )
  })

  test('denies a staff actor whose token roles lack the capability', async () => {
    await expect(
      service().authorizeRole({
        actorId: 'staff-1',
        actorKind: 'staff',
        tokenRoles: ['Observer'],
        requiredCapability: 'reference-data.upload'
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  test('denies a staff actor with no token roles or unknown roles', async () => {
    const client = fakeClient()
    for (const tokenRoles of [undefined, [], ['Unknown']]) {
      await expect(
        service({ client }).authorizeRole({
          actorId: 'staff-1',
          actorKind: 'staff',
          tokenRoles,
          requiredCapability: 'reference-data.read'
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
    }
    expect(client.getUserRoles).not.toHaveBeenCalled()
  })

  test('does not treat token roles as authoritative for a non-staff actor', async () => {
    const client = fakeClient({
      userRolesResult: { ok: true, roles: ['PH1--Observer'] }
    })

    await expect(
      service({ client }).authorizeRole({
        actorId: 'user-1',
        actorKind: 'user',
        tokenRoles: ['Skipper'],
        requiredCapability: 'reference-data.upload'
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(client.getUserRoles).toHaveBeenCalledOnce()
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
        requiredCapability: 'reference-data.upload'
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
        requiredCapability: 'reference-data.upload'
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
    }).authorizeRole({
      actorId: 'user-1',
      requiredCapability: 'reference-data.upload'
    })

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
        requiredCapability: 'reference-data.upload'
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
    userRoleCache.set('user-1', ['PH1234--Skipper'])
    currentTime += 301 * 1000 // expired, no grace for user roles

    const client = fakeClient({
      userRolesResult: { ok: false, code: 'unavailable', message: 'x' }
    })

    await expect(
      service({ client, userRoleCache }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload'
      })
    ).rejects.toThrow(
      expect.objectContaining({ code: 'authorization_service_unavailable' })
    )
  })

  test('reports a safe, structured failure without exposing dependency bodies or identity credentials', async () => {
    const onFailure = vi.fn()
    const client = fakeClient({
      roleDefinitionsResult: {
        ok: false,
        code: 'unavailable',
        message: 'x',
        reason: 'http-500'
      }
    })

    await expect(
      service({ client, onFailure }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload',
        correlationId: 'corr-9'
      })
    ).rejects.toThrow()

    expect(onFailure).toHaveBeenCalledWith({
      stage: 'role-definitions',
      code: 'unavailable',
      reason: 'http-500',
      correlationId: 'corr-9'
    })
  })

  test('reports a capability-check failure when the actor lacks the capability', async () => {
    const onFailure = vi.fn()
    const client = fakeClient({
      userRolesResult: { ok: true, roles: ['AB99--Observer'] }
    })

    await expect(
      service({ client, onFailure }).authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload',
        correlationId: 'corr-10'
      })
    ).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }))

    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      stage: 'capability-check',
      code: 'forbidden',
      reason: 'capability-not-held',
      requiredCapability: 'reference-data.upload',
      correlationId: 'corr-10'
    })
  })
})

describe('#authorizeRole stage success reporting', () => {
  test('reports each stage as successful, with the data source, when authorised', async () => {
    const onSuccess = vi.fn()
    const onFailure = vi.fn()

    await service({ onSuccess, onFailure }).authorizeRole({
      actorId: 'user-1',
      requiredCapability: 'reference-data.read',
      correlationId: 'corr-11'
    })

    expect(onFailure).not.toHaveBeenCalled()
    expect(onSuccess.mock.calls.map(([event]) => event)).toEqual([
      { stage: 'role-definitions', source: 'live', correlationId: 'corr-11' },
      { stage: 'user-roles', source: 'live', correlationId: 'corr-11' },
      {
        stage: 'capability-check',
        requiredCapability: 'reference-data.read',
        correlationId: 'corr-11'
      }
    ])
  })

  test('reports a cache source when data is served from a fresh cache', async () => {
    const roleDefinitionsCache = createRoleDefinitionsCache({ ttlSeconds: 300 })
    roleDefinitionsCache.set(DEFINITIONS)
    const onSuccess = vi.fn()

    await service({ roleDefinitionsCache, onSuccess }).authorizeRole({
      actorId: 'user-1',
      requiredCapability: 'reference-data.read'
    })

    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ stage: 'role-definitions', source: 'cache' })
    )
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
      requiredCapability: 'reference-data.upload'
    })

    expect(client.getRoleDefinitions).not.toHaveBeenCalled()
  })

  test('a cached, fresh user-role entry avoids a repeated live call', async () => {
    const userRoleCache = createUserRoleCache({
      ttlSeconds: 300,
      maximumEntries: 10
    })
    userRoleCache.set('user-1', ['PH1234--Skipper'])
    const client = fakeClient()

    await service({ client, userRoleCache }).authorizeRole({
      actorId: 'user-1',
      requiredCapability: 'reference-data.upload'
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
      requiredCapability: 'reference-data.upload'
    })
    await authService.authorizeRole({
      actorId: 'user-1',
      requiredCapability: 'reference-data.upload'
    })

    expect(client.getRoleDefinitions).toHaveBeenCalledTimes(1)
  })

  test('concurrent calls for the same user deduplicate the live user-roles fetch', async () => {
    const client = fakeClient()
    const authService = service({ client })

    await Promise.all([
      authService.authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload'
      }),
      authService.authorizeRole({
        actorId: 'user-1',
        requiredCapability: 'reference-data.upload'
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
        requiredCapability: 'reference-data.upload'
      }),
      authService.authorizeRole({
        actorId: 'user-2',
        requiredCapability: 'reference-data.upload'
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
      requiredCapability: 'reference-data.upload'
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
      requiredCapability: 'reference-data.upload'
    })
    await authService.authorizeRole({
      actorId: 'user-1',
      requiredCapability: 'reference-data.upload'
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
