// Bounded, in-process, per-user cache for User Profile Service role assignments
// (PRD section 12.5). Strict TTL only (no staleness grace, unlike the
// role-definitions cache): an entry is either fresh or absent, since user-role
// assignments can change at any time and this service must never authorise using
// data beyond its agreed freshness window. Bounded by `maximumEntries` using
// simple insertion-order (oldest-first) eviction, since a true LRU is not
// required by the PRD and would add complexity without a verified need.

const SECONDS_TO_MS = 1000

export function createUserRoleCache({
  ttlSeconds,
  maximumEntries,
  now = () => Date.now()
} = {}) {
  const entries = new Map() // entraObjectId -> { roles, fetchedAt }

  function isFresh(entry) {
    return now() - entry.fetchedAt <= ttlSeconds * SECONDS_TO_MS
  }

  /**
   * Returns the cached `roles` array for `entraObjectId`, or `null` when there is
   * no entry or the entry has expired.
   */
  function get(entraObjectId) {
    const entry = entries.get(entraObjectId)
    if (!entry) {
      return null
    }
    if (!isFresh(entry)) {
      entries.delete(entraObjectId)
      return null
    }
    return entry.roles
  }

  function set(entraObjectId, roles) {
    entries.delete(entraObjectId) // re-insert at the end to track insertion order
    entries.set(entraObjectId, { roles, fetchedAt: now() })
    if (entries.size > maximumEntries) {
      const oldestKey = entries.keys().next().value
      entries.delete(oldestKey)
    }
  }

  function size() {
    return entries.size
  }

  return { get, set, size }
}
