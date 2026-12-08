// Orchestrates User Profile Service-backed role authorization (PRD sections
// 12.5-12.7): resolves and validates the Reference Data Service role-definitions
// catalogue and the authenticated actor's assigned roles (cache-first, with
// bounded in-process caching and deduplicated concurrent refreshes), then
// evaluates whether the actor holds a role granting a required capability.
//
// User Profile Service role entries have the form `{vesselId}--{roleName}`. The
// vessel part is ignored; only `roleName` is looked up in the role-definitions
// catalogue, and access is granted when that role's capabilityIds include the
// required capability (`reference-data.read` or `reference-data.upload`).
// It never trusts role claims from the token or caller input — every role comes
// from a freshly resolved or still-valid cached User Profile Service response.

import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import {
  recordCounter,
  METRIC_NAMES
} from '#/common/helpers/observability/metrics.js'

const ROLE_ENTRY_SEPARATOR = '--'

// Returns the role name from a `{vesselId}--{roleName}` entry, or null when the
// entry is not exactly two non-empty parts (fails closed: grants nothing).
function extractRoleName(entry) {
  const parts = entry.split(ROLE_ENTRY_SEPARATOR)
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null
  }
  return parts[1]
}

function holdsCapability(roles, definitionsByRoleId, requiredCapability) {
  return roles.some((entry) => {
    const roleName = extractRoleName(entry)
    return (
      roleName !== null &&
      (definitionsByRoleId.get(roleName) ?? []).includes(requiredCapability)
    )
  })
}

function raiseAuthorizationError(code, message) {
  const error = new Error(message)
  error.code = code
  error.retryable =
    code === SERVICE_ERROR_CODES.AUTHORIZATION_SERVICE_UNAVAILABLE
  throw error
}

// Resolves the role-definitions catalogue: cache-first, with concurrent-refresh
// deduplication and a stale-but-within-grace resilience fallback on failure.
function createDefinitionsResolver({ client, cache, reportFailure }) {
  let inFlight = null

  return async function resolveDefinitions(correlationId) {
    const cached = cache.get()
    if (cached && !cached.isStale) {
      recordCounter(METRIC_NAMES.ROLE_DEFINITIONS_CACHE_LOOKUPS_TOTAL, 1, {
        result: 'hit'
      })
      return cached.definitionsByRoleId
    }
    recordCounter(METRIC_NAMES.ROLE_DEFINITIONS_CACHE_LOOKUPS_TOTAL, 1, {
      result: 'miss'
    })

    if (!inFlight) {
      inFlight = client.getRoleDefinitions({ correlationId }).finally(() => {
        inFlight = null
      })
    }

    const result = await inFlight
    if (result.ok) {
      cache.set(result.definitionsByRoleId)
      return result.definitionsByRoleId
    }

    reportFailure('role-definitions', result.code, correlationId)
    // A stale-but-within-grace entry remains usable as a resilience fallback;
    // an absent/expired-beyond-grace entry leaves nothing usable.
    return cached ? cached.definitionsByRoleId : null
  }
}

// Resolves an actor's assigned roles: cache-first, with concurrent-refresh
// deduplication per actor. No staleness grace — per-user role assignments can
// change at any time, so a failed refresh never falls back to expired data.
function createUserRolesResolver({ client, cache, reportFailure }) {
  const inFlight = new Map()

  return async function resolveUserRoles(entraObjectId, correlationId) {
    const cached = cache.get(entraObjectId)
    if (cached) {
      recordCounter(METRIC_NAMES.USER_ROLE_CACHE_LOOKUPS_TOTAL, 1, {
        result: 'hit'
      })
      return cached
    }
    recordCounter(METRIC_NAMES.USER_ROLE_CACHE_LOOKUPS_TOTAL, 1, {
      result: 'miss'
    })

    if (!inFlight.has(entraObjectId)) {
      const promise = client
        .getUserRoles({ entraObjectId, correlationId })
        .finally(() => {
          inFlight.delete(entraObjectId)
        })
      inFlight.set(entraObjectId, promise)
    }

    const result = await inFlight.get(entraObjectId)
    if (!result.ok) {
      reportFailure('user-roles', result.code, correlationId)
      return null // no staleness grace for per-user role assignments
    }

    cache.set(entraObjectId, result.roles)
    return result.roles
  }
}

/**
 * @param {Object} dependencies
 * @param {ReturnType<import('./user-profile-service-client.js').createUserProfileServiceClient>} dependencies.client
 * @param {ReturnType<import('./role-definitions-cache.js').createRoleDefinitionsCache>} dependencies.roleDefinitionsCache
 * @param {ReturnType<import('./user-role-cache.js').createUserRoleCache>} dependencies.userRoleCache
 * @param {(event: {stage: string, code: string, correlationId?: string}) => void} [dependencies.onFailure]
 *   Safe, structured failure hook for logging. Never receives tokens or raw
 *   User Profile Service response bodies.
 */
export function createRoleAuthorizationService({
  client,
  roleDefinitionsCache,
  userRoleCache,
  onFailure
} = {}) {
  function reportFailure(stage, code, correlationId) {
    onFailure?.({ stage, code, correlationId })
  }

  const resolveDefinitions = createDefinitionsResolver({
    client,
    cache: roleDefinitionsCache,
    reportFailure
  })
  const resolveUserRoles = createUserRolesResolver({
    client,
    cache: userRoleCache,
    reportFailure
  })

  /**
   * Resolves whether the actor identified by `actorId` (the validated Entra
   * identifier) holds a role whose capabilities include `requiredCapability`,
   * throwing the shared service-error model: `forbidden` (403) for an
   * authenticated-but-unauthorised actor, an unknown role, a malformed role
   * entry, or an unknown user; `authorization_service_unavailable` (503) only
   * when required dependency data cannot be resolved from any usable cache or
   * live call.
   * @returns {Promise<{authorised: true, correlationId?: string}>}
   */
  async function authorizeRole({
    actorId,
    requiredCapability,
    correlationId
  } = {}) {
    if (!actorId || !requiredCapability) {
      raiseAuthorizationError(
        SERVICE_ERROR_CODES.FORBIDDEN,
        'Authorization requires an authenticated actor and a required capability.'
      )
    }

    const definitionsByRoleId = await resolveDefinitions(correlationId)
    if (!definitionsByRoleId) {
      raiseAuthorizationError(
        SERVICE_ERROR_CODES.AUTHORIZATION_SERVICE_UNAVAILABLE,
        'Authorization data is unavailable.'
      )
    }
    const roles = await resolveUserRoles(actorId, correlationId)
    if (!roles) {
      raiseAuthorizationError(
        SERVICE_ERROR_CODES.AUTHORIZATION_SERVICE_UNAVAILABLE,
        'Authorization data is unavailable.'
      )
    }
    if (!holdsCapability(roles, definitionsByRoleId, requiredCapability)) {
      raiseAuthorizationError(
        SERVICE_ERROR_CODES.FORBIDDEN,
        'The actor does not hold the required capability.'
      )
    }

    return { authorised: true, correlationId }
  }

  return { authorizeRole }
}
