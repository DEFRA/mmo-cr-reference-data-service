import { describe, expect, test, vi } from 'vitest'

import { requireWriteAccess } from './write-access.js'

function buildRequest(authorization = 'Bearer abc123') {
  return {
    app: { correlationId: 'corr-1' },
    headers: { authorization }
  }
}

describe('#requireWriteAccess', () => {
  test('authenticates using the raw authorization header and correlation id, then requires the reference-data.upload capability', async () => {
    const authenticate = vi.fn().mockResolvedValue({
      authenticated: true,
      actor: { actorId: 'a1', permissions: [] }
    })
    const authorizeRole = vi.fn().mockResolvedValue({ authorised: true })
    const request = buildRequest()

    const actor = await requireWriteAccess(request, {
      tokenAuthenticator: { authenticate },
      roleAuthorizationService: { authorizeRole }
    })

    expect(authenticate).toHaveBeenCalledWith({
      authorizationHeader: 'Bearer abc123',
      correlationId: 'corr-1'
    })
    expect(authorizeRole).toHaveBeenCalledWith({
      actorId: 'a1',
      requiredCapability: 'reference-data.upload',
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
      requireWriteAccess(buildRequest(), {
        tokenAuthenticator: { authenticate },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'unauthorized' })
    expect(authorizeRole).not.toHaveBeenCalled()
  })

  test('rejects an actor lacking the reference-data.upload capability (e.g. holding only reference-data.read)', async () => {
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
      requireWriteAccess(buildRequest(), {
        tokenAuthenticator: { authenticate },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  test('propagates authorization_service_unavailable when role data cannot be resolved', async () => {
    const authenticate = vi.fn().mockResolvedValue({
      authenticated: true,
      actor: { actorId: 'a1', permissions: [] }
    })
    const authorizeRole = vi.fn().mockRejectedValue(
      Object.assign(new Error('unavailable'), {
        code: 'authorization_service_unavailable'
      })
    )

    await expect(
      requireWriteAccess(buildRequest(), {
        tokenAuthenticator: { authenticate },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'authorization_service_unavailable' })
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

    const actor = await requireWriteAccess(buildRequest(), {
      tokenAuthenticator: { authenticate },
      roleAuthorizationService: { authorizeRole }
    })

    expect(authorizeRole).toHaveBeenCalledWith({
      actorId: 'staff-1',
      actorKind: 'staff',
      tokenRoles: ['Admin'],
      requiredCapability: 'reference-data.upload',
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
      requireWriteAccess(buildRequest(), {
        tokenAuthenticator: { authenticate },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })
})
