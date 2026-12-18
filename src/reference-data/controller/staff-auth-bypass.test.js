import { afterEach, describe, expect, test, vi } from 'vitest'

import { config } from '#/config.js'
import { requireReadAccess } from './read-access.js'
import { requireWriteAccess } from './write-access.js'
import { requireExportAccess } from './export-access.js'
import {
  STAFF_AUTH_BYPASS_ACTOR_ID,
  isStaffAuthBypassActive
} from './staff-auth-bypass.js'

const originalEnvironment = config.get('cdpEnvironment')

function setBypass(enabled, environment = 'local') {
  config.set('staffAuthBypassEnabled', enabled)
  config.set('cdpEnvironment', environment)
}

function buildRequest(headers = {}) {
  return { app: { correlationId: 'corr-1' }, headers }
}

function buildSecurity(authenticated = false) {
  return {
    tokenAuthenticator: {
      authenticate: vi
        .fn()
        .mockResolvedValue(
          authenticated
            ? { authenticated: true, actor: { actorId: 'a1', permissions: [] } }
            : { authenticated: false, failure: { code: 'unauthorized' } }
        )
    },
    roleAuthorizationService: {
      authorizeRole: vi.fn().mockResolvedValue({ authorised: true })
    }
  }
}

const staffHelpers = [
  ['requireWriteAccess', requireWriteAccess],
  ['requireExportAccess', requireExportAccess]
]

afterEach(() => {
  setBypass(false, originalEnvironment)
})

describe('staff auth bypass', () => {
  test('is disabled by default', () => {
    expect(config.get('staffAuthBypassEnabled')).toBe(false)
    expect(isStaffAuthBypassActive()).toBe(false)
  })

  test.each(['prod', 'test', 'perf-test', 'ext-test', 'management'])(
    'never activates in %s even when the flag is true',
    (environment) => {
      setBypass(true, environment)
      expect(isStaffAuthBypassActive()).toBe(false)
    }
  )

  test.each(['local', 'dev'])(
    'activates in %s when the flag is true',
    (env) => {
      setBypass(true, env)
      expect(isStaffAuthBypassActive()).toBe(true)
    }
  )

  describe.each(staffHelpers)('%s (staff-only)', (_name, requireAccess) => {
    test.each([
      ['no token', undefined],
      ['an invalid token', 'Bearer not-a-jwt']
    ])('grants full access with %s and no role checks', async (_l, auth) => {
      setBypass(true)
      const security = buildSecurity(false)

      const actor = await requireAccess(
        buildRequest({ authorization: auth }),
        security
      )

      expect(actor.actorId).toBe(STAFF_AUTH_BYPASS_ACTOR_ID)
      expect(security.tokenAuthenticator.authenticate).not.toHaveBeenCalled()
      expect(
        security.roleAuthorizationService.authorizeRole
      ).not.toHaveBeenCalled()
    })

    test('rejects a missing token when the bypass is disabled', async () => {
      setBypass(false)
      await expect(
        requireAccess(buildRequest(), buildSecurity(false))
      ).rejects.toMatchObject({ code: 'unauthorized' })
    })

    test('keeps normal authentication and authorisation when disabled', async () => {
      setBypass(false)
      const security = buildSecurity(true)

      const actor = await requireAccess(
        buildRequest({ authorization: 'Bearer ok' }),
        security
      )

      expect(actor.actorId).toBe('a1')
      expect(security.roleAuthorizationService.authorizeRole).toHaveBeenCalled()
    })

    test('does not bypass in production even when the flag is true', async () => {
      setBypass(true, 'prod')
      await expect(
        requireAccess(buildRequest(), buildSecurity(false))
      ).rejects.toMatchObject({ code: 'unauthorized' })
    })
  })

  describe('requireReadAccess (external / mixed-access routes)', () => {
    test.each([
      ['no token', {}],
      [
        'spoofed staff headers',
        { 'x-user-type': 'staff', 'x-staff-bypass': 'true' }
      ]
    ])('is never bypassed with %s while the flag is enabled', async (_l, h) => {
      setBypass(true)
      await expect(
        requireReadAccess(buildRequest(h), buildSecurity(false))
      ).rejects.toMatchObject({ code: 'unauthorized' })
    })

    test('keeps normal authentication and authorisation with a valid token', async () => {
      setBypass(true)
      const security = buildSecurity(true)

      const actor = await requireReadAccess(
        buildRequest({ authorization: 'Bearer ok' }),
        security
      )

      expect(actor.actorId).toBe('a1')
      expect(security.roleAuthorizationService.authorizeRole).toHaveBeenCalled()
    })
  })
})
