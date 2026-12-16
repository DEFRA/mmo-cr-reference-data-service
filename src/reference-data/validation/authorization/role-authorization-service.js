// Orchestrates User Profile Service-backed role authorization (PRD sections
// 12.5-12.7): resolves and validates the Reference Data Service role-definitions
// catalogue and the authenticated actor's assigned roles (cache-first, with
// bounded in-process caching and deduplicated concurrent refreshes), then
// evaluates whether the actor holds a role granting a required capability.
//
// User Profile Service role entries have the form `{vesselId}--{roleName}`. The
// vessel part is ignored; only `roleName` is looked up in the role-definitions
// catalogue, and access is granted when that role's capabilityIds include the
// required capability (`reference-data.read`, `reference-data.upload` or `reference-data.export`).
// It never trusts role claims from caller input. The only role source taken from a
// token is the staff (admin) tenant's validated access token (`actorKind: 'staff'`
// with `tokenRoles`, plain role names); every other role comes from a freshly
// resolved or still-valid cached User Profile Service response.

import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { CALLER_KINDS } from '#/common/contracts/authentication-client.js'
import {
  recordCounter,
  METRIC_NAMES
} from '#/common/helpers/observability/metrics.js'

const ROLE_ENTRY_SEPARATOR = '--'

// Ordered stages of role authorization, reported to the onSuccess / onFailure
// hooks so every step's outcome can be logged.
export const AUTHORIZATION_STAGES = Object.freeze({
  ROLE_DEFINITIONS: 'role-definitions',
  USER_ROLES: 'user-roles',
  TOKEN_ROLE_VALIDATION: 'token-role-validation',
  CAPABILITY_CHECK: 'capability-check'
})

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

// Staff (admin) roles come from the validated access token (plain role names);
// the User Profile Service is never consulted for them. Only role counts are
// reported, never role names. A token with no role in the catalogue is denied.
function holdsTokenRoleCapability({
  tokenRoles = [],
  definitionsByRoleId,
  requiredCapability,
  correlationId,
  reportFailure,
  reportSuccess
}) {
  reportSuccess(AUTHORIZATION_STAGES.USER_ROLES, correlationId, {
    source: 'token',
    roleCount: tokenRoles.length
  })
  const recognisedRoles = tokenRoles.filter((roleName) =>
    definitionsByRoleId.has(roleName)
  )
  const roleCounts = {
    roleCount: tokenRoles.length,
    recognisedRoleCount: recognisedRoles.length
  }
  if (recognisedRoles.length === 0) {
    reportFailure(
      AUTHORIZATION_STAGES.TOKEN_ROLE_VALIDATION,
      SERVICE_ERROR_CODES.FORBIDDEN,
      correlationId,
      'no-recognised-role',
      { requiredCapability, ...roleCounts }
    )
    raiseAuthorizationError(
      SERVICE_ERROR_CODES.FORBIDDEN,
      'The actor does not hold the required capability.'
    )
  }
  reportSuccess(AUTHORIZATION_STAGES.TOKEN_ROLE_VALIDATION, correlationId, {
    requiredCapability,
    ...roleCounts
  })
  return recognisedRoles.some((roleName) =>
    definitionsByRoleId.get(roleName).includes(requiredCapability)
  )
}

function raiseAuthorizationError(code, message) {
  const error = new Error(message)
  error.code = code
  error.retryable =
    code === SERVICE_ERROR_CODES.AUTHORIZATION_SERVICE_UNAVAILABLE
  throw error
}

// Failure to resolve dependency data from any usable cache or live call is a 503,
// never a silent denial or grant (the failing stage has already been reported).
function requireResolvedData(data) {
  if (!data) {
    raiseAuthorizationError(
      SERVICE_ERROR_CODES.AUTHORIZATION_SERVICE_UNAVAILABLE,
      'Authorization data is unavailable.'
    )
  }
  return data
}

// Resolves the role-definitions catalogue: cache-first, with concurrent-refresh
// deduplication and a stale-but-within-grace resilience fallback on failure.
function createDefinitionsResolver({
  client,
  cache,
  reportFailure,
  reportSuccess
}) {
  let inFlight = null

  return async function resolveDefinitions(correlationId) {
    const cached = cache.get()
    if (cached && !cached.isStale) {
      recordCounter(METRIC_NAMES.ROLE_DEFINITIONS_CACHE_LOOKUPS_TOTAL, 1, {
        result: 'hit'
      })
      reportSuccess(AUTHORIZATION_STAGES.ROLE_DEFINITIONS, correlationId, {
        source: 'cache'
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
      reportSuccess(AUTHORIZATION_STAGES.ROLE_DEFINITIONS, correlationId, {
        source: 'live'
      })
      return result.definitionsByRoleId
    }

    reportFailure(
      AUTHORIZATION_STAGES.ROLE_DEFINITIONS,
      result.code,
      correlationId,
      result.reason
    )
    // A stale-but-within-grace entry remains usable as a resilience fallback;
    // an absent/expired-beyond-grace entry leaves nothing usable.
    if (cached) {
      reportSuccess(AUTHORIZATION_STAGES.ROLE_DEFINITIONS, correlationId, {
        source: 'stale-cache'
      })
      return cached.definitionsByRoleId
    }
    return null
  }
}

// Resolves an actor's assigned roles: cache-first, with concurrent-refresh
// deduplication per actor. No staleness grace — per-user role assignments can
// change at any time, so a failed refresh never falls back to expired data.
function createUserRolesResolver({
  client,
  cache,
  reportFailure,
  reportSuccess
}) {
  const inFlight = new Map()

  return async function resolveUserRoles(entraObjectId, correlationId) {
    const cached = cache.get(entraObjectId)
    if (cached) {
      recordCounter(METRIC_NAMES.USER_ROLE_CACHE_LOOKUPS_TOTAL, 1, {
        result: 'hit'
      })
      reportSuccess(AUTHORIZATION_STAGES.USER_ROLES, correlationId, {
        source: 'cache'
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
      reportFailure(
        AUTHORIZATION_STAGES.USER_ROLES,
        result.code,
        correlationId,
        result.reason
      )
      return null // no staleness grace for per-user role assignments
    }

    cache.set(entraObjectId, result.roles)
    reportSuccess(AUTHORIZATION_STAGES.USER_ROLES, correlationId, {
      source: 'live'
    })
    return result.roles
  }
}

// Wraps the optional logging hooks so stages can report outcomes without
// checking whether a hook was supplied.
function createReporters({ onFailure, onSuccess }) {
  return {
    reportFailure(stage, code, correlationId, reason, details) {
      onFailure?.({ stage, code, reason, correlationId, ...details })
    },
    reportSuccess(stage, correlationId, details) {
      onSuccess?.({ stage, correlationId, ...details })
    }
  }
}

function assertActorAndCapability({
  actorId,
  requiredCapability,
  correlationId,
  reportFailure
}) {
  if (actorId && requiredCapability) {
    return
  }
  reportFailure(
    AUTHORIZATION_STAGES.CAPABILITY_CHECK,
    SERVICE_ERROR_CODES.FORBIDDEN,
    correlationId,
    'missing-actor-or-capability',
    { requiredCapability }
  )
  raiseAuthorizationError(
    SERVICE_ERROR_CODES.FORBIDDEN,
    'Authorization requires an authenticated actor and a required capability.'
  )
}

function assertCapabilityHeld({
  holdsRequiredCapability,
  requiredCapability,
  correlationId,
  reportFailure,
  reportSuccess
}) {
  if (!holdsRequiredCapability) {
    reportFailure(
      AUTHORIZATION_STAGES.CAPABILITY_CHECK,
      SERVICE_ERROR_CODES.FORBIDDEN,
      correlationId,
      'capability-not-held',
      { requiredCapability }
    )
    raiseAuthorizationError(
      SERVICE_ERROR_CODES.FORBIDDEN,
      'The actor does not hold the required capability.'
    )
  }
  reportSuccess(AUTHORIZATION_STAGES.CAPABILITY_CHECK, correlationId, {
    requiredCapability
  })
}

/**
 * @param {Object} dependencies
 * @param {ReturnType<import('./user-profile-service-client.js').createUserProfileServiceClient>} dependencies.client
 * @param {ReturnType<import('./role-definitions-cache.js').createRoleDefinitionsCache>} dependencies.roleDefinitionsCache
 * @param {ReturnType<import('./user-role-cache.js').createUserRoleCache>} dependencies.userRoleCache
 * @param {(event: {stage: string, code: string, reason?: string, correlationId?: string}) => void} [dependencies.onFailure]
 *   Safe, structured failure hook for logging. Never receives tokens or raw
 *   User Profile Service response bodies.
 * @param {(event: {stage: string, source?: string, requiredCapability?: string, correlationId?: string}) => void} [dependencies.onSuccess]
 *   Safe, structured hook invoked as each authorization stage completes
 *   successfully (`source` is `cache`, `live` or `stale-cache` for data stages).
 */
export function createRoleAuthorizationService({
  client,
  roleDefinitionsCache,
  userRoleCache,
  onFailure,
  onSuccess
} = {}) {
  const { reportFailure, reportSuccess } = createReporters({
    onFailure,
    onSuccess
  })

  const resolveDefinitions = createDefinitionsResolver({
    client,
    cache: roleDefinitionsCache,
    reportFailure,
    reportSuccess
  })
  const resolveUserRoles = createUserRolesResolver({
    client,
    cache: userRoleCache,
    reportFailure,
    reportSuccess
  })

  return {
    authorizeRole: (request) =>
      authorizeRole(
        { resolveDefinitions, resolveUserRoles, reportFailure, reportSuccess },
        request
      )
  }
}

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
async function authorizeRole(
  { resolveDefinitions, resolveUserRoles, reportFailure, reportSuccess },
  { actorId, actorKind, tokenRoles, requiredCapability, correlationId } = {}
) {
  assertActorAndCapability({
    actorId,
    requiredCapability,
    correlationId,
    reportFailure
  })

  const definitionsByRoleId = requireResolvedData(
    await resolveDefinitions(correlationId)
  )

  let holdsRequiredCapability
  if (actorKind === CALLER_KINDS.STAFF) {
    holdsRequiredCapability = holdsTokenRoleCapability({
      tokenRoles,
      definitionsByRoleId,
      requiredCapability,
      correlationId,
      reportFailure,
      reportSuccess
    })
  } else {
    const roles = requireResolvedData(
      await resolveUserRoles(actorId, correlationId)
    )
    holdsRequiredCapability = holdsCapability(
      roles,
      definitionsByRoleId,
      requiredCapability
    )
  }
  assertCapabilityHeld({
    holdsRequiredCapability,
    requiredCapability,
    correlationId,
    reportFailure,
    reportSuccess
  })
  return { authorised: true, correlationId }
}
