import { describe, expect, test } from 'vitest'

import { createRoleDefinitionsCache } from './role-definitions-cache.js'

const DEFINITIONS = new Map([['data-admin', ['reference-data.upload']]])

describe('#createRoleDefinitionsCache', () => {
  test('returns null when nothing has been cached yet', () => {
    const cache = createRoleDefinitionsCache({ ttlSeconds: 300 })

    expect(cache.get()).toBeNull()
  })

  test('returns a fresh entry within the TTL window', () => {
    let currentTime = 1_000_000
    const cache = createRoleDefinitionsCache({
      ttlSeconds: 300,
      now: () => currentTime
    })

    cache.set(DEFINITIONS)
    currentTime += 100 * 1000 // well within the 300s TTL

    expect(cache.get()).toEqual({
      definitionsByRoleId: DEFINITIONS,
      isStale: false
    })
  })

  test('marks an entry stale once past the TTL but within the staleness grace window', () => {
    let currentTime = 1_000_000
    const cache = createRoleDefinitionsCache({
      ttlSeconds: 300,
      maximumStaleSeconds: 900,
      now: () => currentTime
    })

    cache.set(DEFINITIONS)
    currentTime += 301 * 1000 // past the 300s TTL, within the 900s grace

    expect(cache.get()).toEqual({
      definitionsByRoleId: DEFINITIONS,
      isStale: true
    })
  })

  test('returns null once past the staleness grace window', () => {
    let currentTime = 1_000_000
    const cache = createRoleDefinitionsCache({
      ttlSeconds: 300,
      maximumStaleSeconds: 900,
      now: () => currentTime
    })

    cache.set(DEFINITIONS)
    currentTime += (300 + 900 + 1) * 1000 // past TTL + grace

    expect(cache.get()).toBeNull()
  })

  test('with no configured grace period, an entry is unusable immediately past the TTL', () => {
    let currentTime = 1_000_000
    const cache = createRoleDefinitionsCache({
      ttlSeconds: 300,
      now: () => currentTime
    })

    cache.set(DEFINITIONS)
    currentTime += 301 * 1000

    expect(cache.get()).toBeNull()
  })

  test('replacing the cached entry resets the freshness window', () => {
    let currentTime = 1_000_000
    const cache = createRoleDefinitionsCache({
      ttlSeconds: 300,
      now: () => currentTime
    })

    cache.set(DEFINITIONS)
    currentTime += 200 * 1000
    const replacement = new Map([['read-only', ['reference-data.read']]])
    cache.set(replacement)
    currentTime += 200 * 1000 // 400s after the first set, but only 200s after replacement

    expect(cache.get()).toEqual({
      definitionsByRoleId: replacement,
      isStale: false
    })
  })
})
