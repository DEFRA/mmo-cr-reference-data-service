// Resolves and caches the Entra External ID OpenID Connect discovery document to
// locate the published signing-key set (`jwks_uri`), and lazily constructs/reuses a
// `jose` remote JWKS resolver for it. `jose` has no built-in OIDC discovery helper,
// so this module only ever fetches the discovery document itself; all signing-key
// fetching, caching, cooldown and rotation behaviour is delegated to `jose`'s
// `createRemoteJWKSet`, never re-implemented here.
import { createRemoteJWKSet } from 'jose'

import {
  recordCounter,
  METRIC_NAMES
} from '#/common/helpers/observability/metrics.js'

// Errors raised here carry a short, safe `detail` category (never the response
// body, URL or raw cause) so callers can log why metadata resolution failed.
function metadataError(message, detail) {
  const error = new Error(message)
  error.detail = detail
  return error
}

function categorizeFetchError(cause) {
  return cause?.name === 'AbortError' ? 'timeout' : 'network-error'
}

async function fetchMetadataDocument({
  metadataUrl,
  requestTimeoutMs,
  fetchFn
}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs)
  let response
  try {
    response = await fetchFn(metadataUrl, { signal: controller.signal })
  } catch (cause) {
    throw metadataError(
      'Entra OIDC metadata request could not be completed',
      categorizeFetchError(cause)
    )
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    throw metadataError(
      `Entra OIDC metadata request failed with status ${response.status}`,
      `http-${response.status}`
    )
  }

  let body
  try {
    body = await response.json()
  } catch {
    throw metadataError(
      'Entra OIDC metadata document is not valid JSON',
      'invalid-response'
    )
  }
  if (
    !body ||
    typeof body.jwks_uri !== 'string' ||
    body.jwks_uri.length === 0
  ) {
    throw metadataError(
      'Entra OIDC metadata document is missing jwks_uri',
      'missing-jwks-uri'
    )
  }

  return { jwksUri: body.jwks_uri }
}

/**
 * Creates a resolver that provides a `jose`-compatible signing-key getter for
 * `jwtVerify()`, caching both the OIDC metadata lookup and the resulting remote
 * JWKS resolver. Constructing this performs no network call; metadata and keys are
 * only fetched the first time `getKeyResolver()` is awaited, and then reused until
 * `metadataRefreshIntervalSeconds` elapses.
 */
export function createEntraMetadataResolver({
  metadataUrl,
  requestTimeoutMs,
  metadataRefreshIntervalSeconds,
  minimumRefreshIntervalSeconds,
  fetchFn = fetch,
  now = () => Date.now()
} = {}) {
  let cachedMetadata = null // { jwksUri, expiresAt }
  let cachedResolver = null // { jwksUri, resolver }
  let inflightMetadataFetch = null

  async function resolveMetadata() {
    const nowMs = now()
    if (cachedMetadata && cachedMetadata.expiresAt > nowMs) {
      return cachedMetadata
    }
    if (!inflightMetadataFetch) {
      inflightMetadataFetch = fetchMetadataDocument({
        metadataUrl,
        requestTimeoutMs,
        fetchFn
      })
        .then(({ jwksUri }) => {
          recordCounter(METRIC_NAMES.ENTRA_METADATA_REFRESH_TOTAL, 1, {
            result: 'success'
          })
          cachedMetadata = {
            jwksUri,
            expiresAt: now() + metadataRefreshIntervalSeconds * 1000
          }
          return cachedMetadata
        })
        .catch((cause) => {
          recordCounter(METRIC_NAMES.ENTRA_METADATA_REFRESH_TOTAL, 1, {
            result: 'failure'
          })
          throw cause
        })
        .finally(() => {
          inflightMetadataFetch = null
        })
    }
    return inflightMetadataFetch
  }

  function resolveJwksResolver(jwksUri) {
    if (cachedResolver && cachedResolver.jwksUri === jwksUri) {
      return cachedResolver.resolver
    }
    const resolver = createRemoteJWKSet(new URL(jwksUri), {
      cacheMaxAge: metadataRefreshIntervalSeconds * 1000,
      cooldownDuration: minimumRefreshIntervalSeconds * 1000,
      timeoutDuration: requestTimeoutMs
    })
    cachedResolver = { jwksUri, resolver }
    return resolver
  }

  return {
    /**
     * @returns {Promise<import('jose').JWTVerifyGetKey>} resolved lazily and
     * reused across calls until the metadata cache expires.
     */
    async getKeyResolver() {
      const { jwksUri } = await resolveMetadata()
      return resolveJwksResolver(jwksUri)
    }
  }
}
