import { describe, expect, test } from 'vitest'

import { requireAuthenticatedActor } from './permission-check.js'

const READ_ACTOR = { actorId: 'actor-1', permissions: [] }

describe('#requireAuthenticatedActor', () => {
  test('returns the actor for a successful outcome', () => {
    expect(
      requireAuthenticatedActor({ authenticated: true, actor: READ_ACTOR })
    ).toBe(READ_ACTOR)
  })

  test('throws unauthorized for a failed outcome', () => {
    expect(() =>
      requireAuthenticatedActor({
        authenticated: false,
        failure: { message: 'x' }
      })
    ).toThrow(expect.objectContaining({ code: 'unauthorized' }))
  })

  test('throws unauthorized when authenticated but the actor is missing', () => {
    expect(() => requireAuthenticatedActor({ authenticated: true })).toThrow(
      expect.objectContaining({ code: 'unauthorized' })
    )
  })

  test('uses the failure message when present', () => {
    expect(() =>
      requireAuthenticatedActor({
        authenticated: false,
        failure: { message: 'The supplied token is invalid or expired.' }
      })
    ).toThrow('The supplied token is invalid or expired.')
  })

  test('falls back to a default message when no failure is present', () => {
    expect(() => requireAuthenticatedActor(null)).toThrow(
      'Authentication is required.'
    )
  })
})
