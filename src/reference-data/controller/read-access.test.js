import { describe, expect, test, vi } from 'vitest'

import { requireReadAccess } from './read-access.js'

function buildRequest(authorization = 'Bearer abc123') {
  return {
    app: { correlationId: 'corr-1' },
    headers: { authorization }
  }
}

describe('#requireReadAccess', () => {
  test('authenticates using the raw authorization header and correlation id, then requires the reference-data.read role', async () => {
    const authenticate = vi.fn().mockResolvedValue({
      authenticated: true,
      actor: { actorId: 'a1', permissions: [] }
    })
    const authorizeRole = vi.fn().mockResolvedValue({ authorised: true })
    const request = buildRequest()

    const actor = await requireReadAccess(request, {
      tokenAuthenticator: { authenticate },
      roleAuthorizationService: { authorizeRole }
    })

    expect(authenticate).toHaveBeenCalledWith({
      authorizationHeader: 'Bearer abc123',
      correlationId: 'corr-1'
    })
    expect(authorizeRole).toHaveBeenCalledWith({
      actorId: 'a1',
      requiredCapability: 'reference-data.read',
      correlationId: 'corr-1'
    })
    expect(actor).toEqual({ actorId: 'a1', permissions: [] })
  })

  test('rejects an unauthenticated request before any role check', async () => {
    const authenticate = vi.fn().mockResolvedValue({
      authenticated: false,
      failure: { code: 'unauthorized', message: 'x' }
    })
    const authorizeRole = vi.fn()

    await expect(
      requireReadAccess(buildRequest(), {
        tokenAuthenticator: { authenticate },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'unauthorized' })
    expect(authorizeRole).not.toHaveBeenCalled()
  })

  test('rejects when the actor does not hold the reference-data.read role', async () => {
    const authenticate = vi.fn().mockResolvedValue({
      authenticated: true,
      actor: { actorId: 'a1', permissions: [] }
    })
    const authorizeRole = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('forbidden'), { code: 'forbidden' })
      )

    await expect(
      requireReadAccess(buildRequest(), {
        tokenAuthenticator: { authenticate },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  test('authorises a staff actor with its token roles and keeps its caller kind', async () => {
    const authenticate = vi.fn().mockResolvedValue({
      authenticated: true,
      actor: {
        actorId: 'staff-1',
        permissions: [],
        kind: 'staff',
        tokenRoles: ['Admin']
      }
    })
    const authorizeRole = vi.fn().mockResolvedValue({ authorised: true })

    const actor = await requireReadAccess(buildRequest(), {
      tokenAuthenticator: { authenticate },
      roleAuthorizationService: { authorizeRole }
    })

    expect(authorizeRole).toHaveBeenCalledWith({
      actorId: 'staff-1',
      actorKind: 'staff',
      tokenRoles: ['Admin'],
      requiredCapability: 'reference-data.read',
      correlationId: 'corr-1'
    })
    expect(actor.kind).toBe('staff')
  })

  test('denies an authenticated staff actor who holds no role granting the capability', async () => {
    const authenticate = vi.fn().mockResolvedValue({
      authenticated: true,
      actor: { actorId: 'staff-1', permissions: [], kind: 'staff' }
    })
    const authorizeRole = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('forbidden'), { code: 'forbidden' })
      )

    await expect(
      requireReadAccess(buildRequest(), {
        tokenAuthenticator: { authenticate },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })
})
