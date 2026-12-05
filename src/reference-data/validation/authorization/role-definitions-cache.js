// Single-entry, in-process cache for the Reference Data Service role-definitions
// catalogue (PRD section 12.6). There is exactly one catalogue (keyed by this
// service's own serviceId), so no eviction/bounding is required beyond holding one
// entry. Supports a bounded staleness grace period: an entry remains usable as a
// resilience fallback for `maximumStaleSeconds` after its `ttlSeconds` freshness
// window expires, but is never used once that grace period has also elapsed
// ("do not use expired cache entries after refresh failure").

const SECONDS_TO_MS = 1000

export function createRoleDefinitionsCache({
  ttlSeconds,
  maximumStaleSeconds = 0,
  now = () => Date.now()
} = {}) {
  let entry = null // { definitionsByRoleId, fetchedAt }

  function freshUntil() {
    return entry.fetchedAt + ttlSeconds * SECONDS_TO_MS
  }

  function staleUntil() {
    return freshUntil() + maximumStaleSeconds * SECONDS_TO_MS
  }

  /**
   * Returns `{ definitionsByRoleId, isStale }` for a usable (fresh or within
   * grace) entry, or `null` when there is nothing usable (no entry yet, or the
   * entry is beyond its staleness grace period).
   */
  function get() {
    if (!entry) {
      return null
    }
    const currentTime = now()
    if (currentTime > staleUntil()) {
      return null
    }
    return {
      definitionsByRoleId: entry.definitionsByRoleId,
      isStale: currentTime > freshUntil()
    }
  }

  function set(definitionsByRoleId) {
    entry = { definitionsByRoleId, fetchedAt: now() }
  }

  return { get, set }
}
