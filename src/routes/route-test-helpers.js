// Shared authentication stub and Hapi test-server bootstrap reused by every
// route integration test.

import { afterAll } from 'vitest'
import { createServer } from '#/server.js'

// Default token -> actor/role fixture shared by every route test that does
// not need a custom authorisation matrix; mirrors the production shape
// (an authenticated actor holding no token-derived permissions, with roles
// resolved separately by the stub role-authorization service below).
const DEFAULT_ACTORS_BY_TOKEN = {
  'read-token': { actorId: 'a1', roles: ['reference-data.read'] }
}

function extractBearerToken(authorizationHeader) {
  if (
    typeof authorizationHeader !== 'string' ||
    !authorizationHeader.startsWith('Bearer ')
  ) {
    return null
  }
  const token = authorizationHeader.slice('Bearer '.length).trim()
  return token.length > 0 ? token : null
}

// Builds a fake `{ tokenAuthenticator, roleAuthorizationService }` security
// bundle matching the production Validation Module shape. `actorsByToken`
// maps a bearer token to `{ actorId, roles }`; pass a custom map to test
// authorised/denied role combinations beyond the `read-token` default.
export function createStubSecurity({
  actorsByToken = DEFAULT_ACTORS_BY_TOKEN
} = {}) {
  async function authenticate({ authorizationHeader, correlationId } = {}) {
    const token = extractBearerToken(authorizationHeader)
    const entry = token ? actorsByToken[token] : undefined
    if (!entry) {
      return {
        authenticated: false,
        failure: { code: 'unauthorized', message: 'x' },
        correlationId
      }
    }
    return {
      authenticated: true,
      actor: { actorId: entry.actorId, permissions: [] },
      correlationId
    }
  }

  async function authorizeRole({
    actorId,
    requiredCapability,
    correlationId
  } = {}) {
    const entry = Object.values(actorsByToken).find(
      (candidate) => candidate.actorId === actorId
    )
    if (entry?.roles?.includes(requiredCapability)) {
      return { authorised: true, correlationId }
    }
    const error = new Error('The actor does not hold the required capability.')
    error.code = 'forbidden'
    throw error
  }

  return {
    tokenAuthenticator: { authenticate },
    roleAuthorizationService: { authorizeRole }
  }
}

export async function buildTestServerWithRoutes(routes) {
  const server = await createServer()
  server.route(routes)
  await server.initialize()
  return server
}

// Builds a test server for a collection handler and, when supplied, its
// matching GET-by-id item handler (e.g. map-land has no item route).
export function buildCollectionRouteTestServer({
  collectionPath,
  itemPath,
  collectionHandler,
  itemHandler
}) {
  const routes = [
    { method: 'GET', path: collectionPath, handler: collectionHandler }
  ]
  if (itemPath && itemHandler) {
    routes.push({ method: 'GET', path: itemPath, handler: itemHandler })
  }
  return buildTestServerWithRoutes(routes)
}

// Registers the standard teardown for a describe-scoped mutable `server`
// reference (`getServer` must read the same variable a test assigns to).
export function registerServerTeardown(getServer) {
  afterAll(async () => {
    const server = getServer()
    if (server) {
      await server.stop()
    }
  })
}

export async function injectAuthenticatedGet(server, url, extraHeaders = {}) {
  return server.inject({
    method: 'GET',
    url,
    headers: { authorization: 'Bearer read-token', ...extraHeaders }
  })
}

// Shared fake Hapi response-toolkit for route handlers tested by direct
// invocation (health/readiness/dependency-status) rather than via
// `server.inject`. Records the payload/status/headers set through the
// chainable `h.response(payload).code(x).header(name, value)` API.
export function createFakeToolkit() {
  const calls = { payload: null, statusCode: null, headers: {} }
  const response = {
    code(statusCode) {
      calls.statusCode = statusCode
      return response
    },
    header(name, value) {
      calls.headers[name] = value
      return response
    }
  }
  return {
    h: {
      response: (payload) => {
        calls.payload = payload
        return response
      }
    },
    calls
  }
}
