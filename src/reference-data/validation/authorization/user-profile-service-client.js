// HTTP client for the existing User Profile Service user-role and role-definition
// endpoints (PRD section 12.5-12.6). Follows the same fetch/timeout/retry
// conventions as `../authentication/http-authentication-client.js`. Constructing
// this client performs no network call. Every response is strictly validated
// before use; a malformed, mismatched, or unreachable response is always reported
// as `unavailable` (never silently treated as authorised or denied), since we
// cannot distinguish "the user has no roles" from "the service lied to us"
// without that validation.

const HTTP_STATUS_BAD_GATEWAY = 502
const HTTP_STATUS_SERVICE_UNAVAILABLE = 503
const HTTP_STATUS_GATEWAY_TIMEOUT = 504
const RETRYABLE_STATUSES = new Set([
  HTTP_STATUS_BAD_GATEWAY,
  HTTP_STATUS_SERVICE_UNAVAILABLE,
  HTTP_STATUS_GATEWAY_TIMEOUT
])

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function unavailable(message) {
  return { ok: false, code: 'unavailable', message }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0
}

const MALFORMED_RESPONSE_MESSAGE =
  'User Profile Service returned a malformed response.'

function isValidRoleDefinition(role) {
  return (
    Boolean(role) &&
    isNonEmptyString(role.roleId) &&
    Array.isArray(role.capabilityIds) &&
    role.capabilityIds.every((capability) => typeof capability === 'string')
  )
}

// Validates the exact confirmed contract:
// { schemaVersion, definitionsVersion, userId, roles: string[] }
function parseUserRolesBody(body, requestedEntraObjectId) {
  if (
    !body ||
    !isNonEmptyString(body.userId) ||
    !Array.isArray(body.roles) ||
    !body.roles.every((role) => typeof role === 'string')
  ) {
    return null
  }
  if (body.userId !== requestedEntraObjectId) {
    return null
  }
  return { roles: body.roles }
}

// Validates the exact confirmed contract:
// { schemaVersion, definitionsVersion, serviceId, updatedAt,
//   roles: [{ roleId, capabilityIds: string[] }] }
function parseRoleDefinitionsBody(body, expectedServiceId) {
  if (
    !body ||
    !isNonEmptyString(body.serviceId) ||
    !Array.isArray(body.roles) ||
    body.roles.length === 0
  ) {
    return null
  }
  if (body.serviceId !== expectedServiceId) {
    return null
  }

  const definitionsByRoleId = new Map()
  for (const role of body.roles) {
    if (!isValidRoleDefinition(role)) {
      return null
    }
    definitionsByRoleId.set(role.roleId, role.capabilityIds)
  }

  return { definitionsByRoleId }
}

async function sendRequest({
  url,
  correlationId,
  timeoutMs,
  fetchFn,
  tracingHeader
}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchFn(url, {
      method: 'GET',
      headers: correlationId ? { [tracingHeader]: correlationId } : {},
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
  }
}

async function attemptRequest(options, { url, correlationId }) {
  const { timeoutMs, fetchFn, tracingHeader } = options
  const response = await sendRequest({
    url,
    correlationId,
    timeoutMs,
    fetchFn,
    tracingHeader
  })

  if (!response.ok) {
    const error = new Error(
      `User Profile Service responded with status ${response.status}`
    )
    error.retryableStatus = RETRYABLE_STATUSES.has(response.status)
    throw error
  }

  let body
  try {
    body = await response.json()
  } catch {
    return unavailable(MALFORMED_RESPONSE_MESSAGE)
  }
  return { ok: true, body }
}

async function requestWithRetry(options, { url, correlationId }) {
  const { retryCount, retryDelayMs } = options

  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    try {
      return await attemptRequest(options, { url, correlationId })
    } catch (cause) {
      const isLastAttempt = attempt === retryCount
      if (isLastAttempt || cause.retryableStatus === false) {
        return unavailable('User Profile Service is unavailable.')
      }
      await sleep(retryDelayMs)
    }
  }

  return unavailable('User Profile Service is unavailable.')
}

/**
 * Minimal User Profile Service HTTP client. Constructing this client performs no
 * network call; every request is only made when the corresponding method is
 * invoked.
 */
export function createUserProfileServiceClient({
  userRolesUrlTemplate,
  roleDefinitionsUrl,
  serviceId,
  timeoutMs,
  retryCount = 0,
  retryDelayMs = 0,
  tracingHeader = 'x-cdp-request-id',
  fetchFn = fetch
} = {}) {
  const options = {
    timeoutMs,
    retryCount,
    retryDelayMs,
    tracingHeader,
    fetchFn
  }

  async function getUserRoles({ entraObjectId, correlationId } = {}) {
    if (!entraObjectId) {
      return unavailable('A validated Entra identifier is required.')
    }
    if (!userRolesUrlTemplate) {
      return unavailable('User Profile Service is not configured.')
    }

    const url = userRolesUrlTemplate.replace(
      '{entraObjectId}',
      encodeURIComponent(entraObjectId)
    )
    const result = await requestWithRetry(options, { url, correlationId })
    if (!result.ok) {
      return result
    }

    const parsed = parseUserRolesBody(result.body, entraObjectId)
    if (!parsed) {
      return unavailable(MALFORMED_RESPONSE_MESSAGE)
    }
    return { ok: true, roles: parsed.roles }
  }

  async function getRoleDefinitions({ correlationId } = {}) {
    if (!roleDefinitionsUrl || !serviceId) {
      return unavailable('User Profile Service is not configured.')
    }

    const result = await requestWithRetry(options, {
      url: roleDefinitionsUrl,
      correlationId
    })
    if (!result.ok) {
      return result
    }

    const parsed = parseRoleDefinitionsBody(result.body, serviceId)
    if (!parsed) {
      return unavailable(MALFORMED_RESPONSE_MESSAGE)
    }
    return { ok: true, definitionsByRoleId: parsed.definitionsByRoleId }
  }

  return { getUserRoles, getRoleDefinitions }
}
