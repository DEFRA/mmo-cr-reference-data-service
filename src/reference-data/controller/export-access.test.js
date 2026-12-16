import { describe, expect, test, vi } from 'vitest'

import { requireExportAccess } from './export-access.js'

const ACTOR = {
  actorId: 'staff-1',
  permissions: [],
  kind: 'staff',
  tokenRoles: ['Admin']
}

function buildRequest() {
  return {
    app: { correlationId: 'corr-1' },
    headers: { authorization: 'Bearer abc123' }
  }
}

function buildSecurity({ authorize }) {
  return {
    tokenAuthenticator: {
      authenticate: vi
        .fn()
        .mockResolvedValue({ authenticated: true, actor: ACTOR })
    },
    roleAuthorizationService: { authorizeRole: authorize }
  }
}

describe('#requireExportAccess', () => {
  test('requires the reference-data.export capability for the authenticated actor', async () => {
    const authorizeRole = vi.fn().mockResolvedValue({ authorised: true })

    const actor = await requireExportAccess(
      buildRequest(),
      buildSecurity({ authorize: authorizeRole })
    )

    expect(authorizeRole).toHaveBeenCalledWith({
      actorId: 'staff-1',
      actorKind: 'staff',
      tokenRoles: ['Admin'],
      requiredCapability: 'reference-data.export',
      correlationId: 'corr-1'
    })
    expect(actor).toEqual(ACTOR)
  })

  test('rejects an unauthenticated request before any role check', async () => {
    const authorizeRole = vi.fn()

    await expect(
      requireExportAccess(buildRequest(), {
        tokenAuthenticator: {
          authenticate: vi.fn().mockResolvedValue({
            authenticated: false,
            failure: { code: 'unauthorized', message: 'x' }
          })
        },
        roleAuthorizationService: { authorizeRole }
      })
    ).rejects.toMatchObject({ code: 'unauthorized' })
    expect(authorizeRole).not.toHaveBeenCalled()
  })

  test('rejects an actor whose roles do not grant the export capability', async () => {
    const authorizeRole = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('forbidden'), { code: 'forbidden' })
      )

    await expect(
      requireExportAccess(
        buildRequest(),
        buildSecurity({ authorize: authorizeRole })
      )
    ).rejects.toMatchObject({ code: 'forbidden' })
  })
})
