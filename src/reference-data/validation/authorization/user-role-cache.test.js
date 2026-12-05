import { describe, expect, test } from 'vitest'

import { createUserRoleCache } from './user-role-cache.js'

describe('#createUserRoleCache', () => {
  test('returns null for a user with no cached entry', () => {
    const cache = createUserRoleCache({ ttlSeconds: 300, maximumEntries: 10 })

    expect(cache.get('user-1')).toBeNull()
  })

  test('returns the cached roles within the TTL window', () => {
    let currentTime = 1_000_000
    const cache = createUserRoleCache({
      ttlSeconds: 300,
      maximumEntries: 10,
      now: () => currentTime
    })

    cache.set('user-1', ['data-admin'])
    currentTime += 100 * 1000

    expect(cache.get('user-1')).toEqual(['data-admin'])
  })

  test('returns null once an entry has expired, with no staleness grace', () => {
    let currentTime = 1_000_000
    const cache = createUserRoleCache({
      ttlSeconds: 300,
      maximumEntries: 10,
      now: () => currentTime
    })

    cache.set('user-1', ['data-admin'])
    currentTime += 301 * 1000

    expect(cache.get('user-1')).toBeNull()
  })

  test('removes an expired entry from the cache once observed', () => {
    let currentTime = 1_000_000
    const cache = createUserRoleCache({
      ttlSeconds: 300,
      maximumEntries: 10,
      now: () => currentTime
    })

    cache.set('user-1', ['data-admin'])
    currentTime += 301 * 1000
    cache.get('user-1')

    expect(cache.size()).toBe(0)
  })

  test('caches entries independently per user', () => {
    const cache = createUserRoleCache({ ttlSeconds: 300, maximumEntries: 10 })

    cache.set('user-1', ['data-admin'])
    cache.set('user-2', [])

    expect(cache.get('user-1')).toEqual(['data-admin'])
    expect(cache.get('user-2')).toEqual([])
  })

  test('evicts the oldest entry once the maximum number of entries is exceeded', () => {
    const cache = createUserRoleCache({ ttlSeconds: 300, maximumEntries: 2 })

    cache.set('user-1', ['data-admin'])
    cache.set('user-2', [])
    cache.set('user-3', [])

    expect(cache.size()).toBe(2)
    expect(cache.get('user-1')).toBeNull()
    expect(cache.get('user-2')).toEqual([])
    expect(cache.get('user-3')).toEqual([])
  })

  test('replacing an existing entry does not count twice toward the bound', () => {
    const cache = createUserRoleCache({ ttlSeconds: 300, maximumEntries: 2 })

    cache.set('user-1', ['data-admin'])
    cache.set('user-2', [])
    cache.set('user-1', ['data-admin', 'read-only'])

    expect(cache.size()).toBe(2)
    expect(cache.get('user-1')).toEqual(['data-admin', 'read-only'])
    expect(cache.get('user-2')).toEqual([])
  })
})
