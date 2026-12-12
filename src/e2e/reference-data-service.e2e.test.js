// Step 28: minimal end-to-end HTTP smoke suite. Exercises the real Hapi.js API
// (Floci -> Persistence Module -> startup hydration -> In-Memory Data Store ->
// public HTTP routes -> validation-only upload -> atomic replacement -> manifest
// activation -> updated read API -> restart hydration) against a real local Floci
// instance. Requires `npm run floci:up` first; self-skips when Floci is unreachable
// so `npm test` never depends on Docker. Run explicitly with `npm run test:e2e`.
//
// Deliberately ONE sequential smoke workflow (not independent tests) — later steps
// depend on state produced by earlier ones (captured ETags, the ports replacement).
// `afterAll` always runs cleanup regardless of any earlier test failure.
//
// Authentication/authorization (Step 05): production routes always use the real
// Entra External ID token authenticator and the real User Profile Service-backed
// role-authorization service — never a bypass. This suite starts two tiny local
// HTTP stub servers: one serving the Entra OIDC discovery document and JWKS (so
// `jose`'s real remote-JWKS verification path runs against genuine RS256-signed
// tokens), and one serving the documented User Profile Service `/user-roles` and
// `/role-definitions` contract. Actor identity always comes from the validated
// token's `oid` claim; roles always come from the stub User Profile Service —
// never a token claim, never a fallback.

import { createServer as createHttpServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'
import { calculateDeterministicEtag } from '#/reference-data/query/result-etag.js'

const FLOCI_HEALTH_URL = 'http://localhost:4566/_floci/health'
const BUCKET = 'mmo-cr-reference-data-service'
const TEST_RUN_PREFIX = `e2e-${randomUUID()}`

const ENTRA_ISSUER = 'https://login.example.com/e2e-tenant-id/v2.0'
const ENTRA_AUDIENCE = 'api://e2e-reference-data-service'
const ENTRA_STAFF_ISSUER = 'https://staff.example.com/e2e-staff-tenant/v2.0'
const ENTRA_STAFF_AUDIENCE = 'api://e2e-reference-data-service-staff'
const ENTRA_IDENTIFIER_CLAIM = 'oid'
const AUTHORIZATION_SERVICE_ID = 'reference-data-service'
const DUMMY_AWS_SECRET = 'test'

// Entra object ids (`oid` claim) for the three E2E actors; roles are assigned
// exclusively by the stub User Profile Service below, never derived from the
// token itself.
const READER_OID = 'e2e-reader'
const WRITER_OID = 'e2e-writer'
const NO_ROLE_OID = 'e2e-none'
const STAFF_READER_OID = 'e2e-staff-reader'
const STAFF_NO_ROLE_OID = 'e2e-staff-none'
const STAFF_EXPORTER_OID = 'e2e-staff-exporter'

const ROLES_BY_OID = {
  [READER_OID]: ['PH1234--Observer'],
  [WRITER_OID]: ['PH1234--Observer', 'PH1234--DataAdmin'],
  [NO_ROLE_OID]: [],
  [STAFF_READER_OID]: ['admin--Observer'],
  [STAFF_NO_ROLE_OID]: [],
  [STAFF_EXPORTER_OID]: ['admin--Exporter']
}

const ROLE_DEFINITIONS = [
  { roleId: 'Observer', capabilityIds: ['reference-data.read'] },
  {
    roleId: 'DataAdmin',
    capabilityIds: ['reference-data.read', 'reference-data.upload']
  },
  {
    roleId: 'Exporter',
    capabilityIds: ['reference-data.read', 'reference-data.export']
  }
]

// Real signed JWTs for each actor; assigned in `beforeAll` once the signing key
// pair is generated. Declared `let` (not `const`) because every test below
// references them by name via `Bearer ${READ_TOKEN}` template literals
// evaluated at test-execution time, after `beforeAll` has already run.
let READ_TOKEN
let WRITE_TOKEN
let NO_PERMISSION_TOKEN
let STAFF_READ_TOKEN
let STAFF_NO_PERMISSION_TOKEN
let STAFF_EXPORT_TOKEN
let STAFF_TOKEN_WITH_USER_AUDIENCE
// A plain opaque string, never a signed JWT — proves the real authenticator
// rejects any non-Entra credential outright, with no legacy mock fallback.
const LEGACY_MOCK_TOKEN = 'e2e-legacy-mock-token'

const capturedLogs = vi.hoisted(() => [])
vi.mock('#/common/helpers/logging/logger.js', () => ({
  createLogger: () => {
    const record =
      (level) =>
      (...args) =>
        capturedLogs.push({ level, args })
    return {
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
      debug: record('debug')
    }
  }
}))

let floccyAvailable = false
try {
  const response = await fetch(FLOCI_HEALTH_URL, {
    signal: AbortSignal.timeout(1000)
  })
  floccyAvailable = response.ok
} catch {
  floccyAvailable = false
}

// Generates a fresh RS256 key pair and the corresponding public JWK, mirroring
// the signing-material pattern used by `entra-token-authenticator.test.js`.
async function createSigningMaterial(kid = 'e2e-key-1') {
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true
  })
  const jwk = await exportJWK(publicKey)
  jwk.kid = kid
  jwk.use = 'sig'
  jwk.alg = 'RS256'
  return { privateKey, jwk }
}

async function signActorToken(
  privateKey,
  kid,
  oid,
  { issuer = ENTRA_ISSUER, audience = ENTRA_AUDIENCE } = {}
) {
  return new SignJWT({ [ENTRA_IDENTIFIER_CLAIM]: oid })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setIssuedAt()
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime('1h')
    .sign(privateKey)
}

// Real local HTTP server speaking the Entra OpenID Connect discovery contract —
// the production `entra-metadata-resolver.js` (and `jose`'s real remote-JWKS
// fetch/verify path) is exercised for real against this, never a bypass.
function startEntraMetadataServer(jwk) {
  return new Promise((resolve) => {
    const server = createHttpServer((request, response) => {
      const baseUrl = `http://localhost:${server.address().port}`
      if (request.url === '/.well-known/openid-configuration') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ jwks_uri: `${baseUrl}/discovery/keys` }))
        return
      }
      if (request.url === '/discovery/keys') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ keys: [jwk] }))
        return
      }
      response.writeHead(404).end()
    })
    server.listen(0, () => resolve(server))
  })
}

// Real local HTTP server speaking the documented User Profile Service contract
// (PRD sections 12.5-12.6) — the production `user-profile-service-client.js`
// code path is exercised for real against this, never a bypass. Roles are
// looked up only by the validated `oid`, never supplied by the caller.
function startUserProfileServiceServer() {
  return new Promise((resolve) => {
    const server = createHttpServer((request, response) => {
      if (request.url === '/role-definitions') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            schemaVersion: '1.0',
            definitionsVersion: 'e2e-1',
            serviceId: AUTHORIZATION_SERVICE_ID,
            updatedAt: '2026-01-01T00:00:00Z',
            roles: ROLE_DEFINITIONS
          })
        )
        return
      }
      const match = request.url?.match(/^\/user-roles\/([^/?]+)/)
      const oid = match ? decodeURIComponent(match[1]) : null
      const roles = oid ? ROLES_BY_OID[oid] : undefined
      if (!roles) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          schemaVersion: '1.0',
          definitionsVersion: 'e2e-1',
          userId: oid,
          roles
        })
      )
    })
    server.listen(0, () => resolve(server))
  })
}

function stopHttpServer(server) {
  return new Promise((resolve) => server.close(() => resolve()))
}

// `If-Match` is checked against the active manifest entry's deterministic
// `{collectionId, version}` etag (Step 22), which is a different value from the
// per-request collection-read ETag exposed on `GET` responses — this fetches the
// former directly from the manifest, exactly as `replaceCollection` computes it.
async function getManifestDeterministicEtag(server, dataset, readToken) {
  const manifest = await server.inject({
    method: 'GET',
    url: '/api/v1/reference-data/manifest',
    headers: { authorization: `Bearer ${readToken}` }
  })
  const entry = manifest.result.datasets.find(
    (item) => item.dataset === dataset
  )
  return calculateDeterministicEtag({
    collectionId: entry.collectionId,
    version: entry.version
  })
}

async function waitForReadiness(
  server,
  { timeoutMs = 8000, intervalMs = 100 } = {}
) {
  const deadline = Date.now() + timeoutMs
  let lastResponse
  while (Date.now() < deadline) {
    lastResponse = await server.inject({ method: 'GET', url: '/health/ready' })
    if (lastResponse.statusCode === 200) {
      return lastResponse
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(
    `Readiness was not achieved within ${timeoutMs}ms (last status ${lastResponse?.statusCode})`
  )
}

describe.skipIf(!floccyAvailable)(
  'Reference Data Service E2E smoke workflow',
  () => {
    let entraServer
    let userProfileServer
    let server
    let cacheRefreshModule
    let persistenceModule
    let originalPortsEntry
    let portsEtagBeforeReplacement
    let portsEtagAfterReplacement
    let replacedPortName

    async function buildHydratedApp() {
      vi.resetModules()
      const { createServer } = await import('#/server.js')
      cacheRefreshModule =
        await import('#/reference-data/cache-refresh/index.js')
      const app = await createServer()
      await app.start()
      const hydration = await cacheRefreshModule.cacheRefresh.hydrate()
      expect(hydration.status).toBe('completed')
      return app
    }

    beforeAll(async () => {
      // This suite needs real network access to Floci and the stub Entra/User
      // Profile Service servers; the repo's global setup file auto-mocks `fetch`
      // for every test. `jose`'s remote-JWKS fetch also bypasses `fetchMock`
      // entirely (it uses its own internal HTTP client), so this must be real.
      global.fetchMock?.disableMocks()

      const health = await fetch(FLOCI_HEALTH_URL)
      expect(health.ok).toBe(true)

      const { privateKey, jwk } = await createSigningMaterial()
      entraServer = await startEntraMetadataServer(jwk)
      const entraMetadataUrl = `http://localhost:${entraServer.address().port}/.well-known/openid-configuration`

      userProfileServer = await startUserProfileServiceServer()
      const userProfileServiceUrl = `http://localhost:${userProfileServer.address().port}`

      READ_TOKEN = await signActorToken(privateKey, jwk.kid, READER_OID)
      WRITE_TOKEN = await signActorToken(privateKey, jwk.kid, WRITER_OID)
      NO_PERMISSION_TOKEN = await signActorToken(
        privateKey,
        jwk.kid,
        NO_ROLE_OID
      )
      const staffClaims = {
        issuer: ENTRA_STAFF_ISSUER,
        audience: ENTRA_STAFF_AUDIENCE
      }
      STAFF_READ_TOKEN = await signActorToken(
        privateKey,
        jwk.kid,
        STAFF_READER_OID,
        staffClaims
      )
      STAFF_NO_PERMISSION_TOKEN = await signActorToken(
        privateKey,
        jwk.kid,
        STAFF_NO_ROLE_OID,
        staffClaims
      )
      STAFF_EXPORT_TOKEN = await signActorToken(
        privateKey,
        jwk.kid,
        STAFF_EXPORTER_OID,
        staffClaims
      )
      STAFF_TOKEN_WITH_USER_AUDIENCE = await signActorToken(
        privateKey,
        jwk.kid,
        STAFF_READER_OID,
        { issuer: ENTRA_STAFF_ISSUER }
      )

      vi.stubEnv('PORT', '0')
      vi.stubEnv('AWS_REGION', 'eu-west-2')
      vi.stubEnv('AWS_ACCESS_KEY_ID', DUMMY_AWS_SECRET)
      vi.stubEnv('AWS_SECRET_ACCESS_KEY', DUMMY_AWS_SECRET)
      vi.stubEnv('AWS_ENDPOINT_URL', 'http://localhost:4566')
      vi.stubEnv('S3_FORCE_PATH_STYLE', 'true')
      vi.stubEnv('REFERENCE_DATA_BUCKET', BUCKET)
      vi.stubEnv('ENTRA_USER_ISSUER', ENTRA_ISSUER)
      vi.stubEnv('ENTRA_USER_AUDIENCE', ENTRA_AUDIENCE)
      vi.stubEnv('ENTRA_USER_OIDC_METADATA_URL', entraMetadataUrl)
      vi.stubEnv('ENTRA_STAFF_ISSUER', ENTRA_STAFF_ISSUER)
      vi.stubEnv('ENTRA_STAFF_AUDIENCE', ENTRA_STAFF_AUDIENCE)
      vi.stubEnv('ENTRA_STAFF_OIDC_METADATA_URL', entraMetadataUrl)
      vi.stubEnv('ENTRA_USER_ID_CLAIM', ENTRA_IDENTIFIER_CLAIM)
      vi.stubEnv('AUTHORIZATION_SERVICE_ID', AUTHORIZATION_SERVICE_ID)
      vi.stubEnv(
        'AUTHORIZATION_USER_ROLES_URL_TEMPLATE',
        `${userProfileServiceUrl}/user-roles/{entraObjectId}`
      )
      vi.stubEnv(
        'AUTHORIZATION_ROLE_DEFINITIONS_URL',
        `${userProfileServiceUrl}/role-definitions`
      )
      vi.stubEnv('REFERENCE_DATA_AUTO_START_CACHE_REFRESH', 'false')

      persistenceModule = await import('#/reference-data/persistence/index.js')
      const { bootstrapLocalReferenceData, SEED_MANIFEST_ID, SEED_TIMESTAMP } =
        await import('#/reference-data/command/bootstrap-local-reference-data.js')
      const { validateManifest } =
        await import('#/reference-data/cache-refresh/manifest-validation.js')
      const { SEED_DATASET_ORDER } =
        await import('#/reference-data/command/seed-loader.js')
      const { createInMemoryDataStore } =
        await import('#/reference-data/in-memory-store/index.js')
      const { config } = await import('#/config.js')

      // Only (re-)bootstraps when no valid manifest yet covers every mandatory dataset
      // (same guard used by the Step 27 Floci suites — safe regardless of whichever
      // Floci-dependent suite last ran against this bucket).
      const hasValidCompleteManifest = async () => {
        try {
          const { manifest } =
            await persistenceModule.persistence.readManifest()
          if (!validateManifest(manifest).valid) {
            return false
          }
          return SEED_DATASET_ORDER.every((dataset) =>
            manifest.datasets.some((entry) => entry.dataset === dataset)
          )
        } catch {
          return false
        }
      }
      if (!(await hasValidCompleteManifest())) {
        await persistenceModule.persistence.writeManifest({
          manifest: {
            manifestId: SEED_MANIFEST_ID,
            version: 'reset-baseline',
            generatedAt: SEED_TIMESTAMP,
            datasets: []
          }
        })
        const summary = await bootstrapLocalReferenceData({
          config,
          persistence: persistenceModule.persistence,
          store: createInMemoryDataStore(),
          logger: { info: () => {}, error: () => {}, warn: () => {} }
        })
        expect(summary.status).toBe('completed')
      }

      const { manifest } = await persistenceModule.persistence.readManifest()
      originalPortsEntry = manifest.datasets.find(
        (entry) => entry.dataset === 'ports'
      )

      server = await buildHydratedApp()
      await waitForReadiness(server)
    })

    afterAll(async () => {
      if (server) {
        await server.stop()
      }
      if (entraServer) {
        await stopHttpServer(entraServer)
      }
      if (userProfileServer) {
        await stopHttpServer(userProfileServer)
      }
      // Restores the exact original active ports entry (Step 27 technique): the
      // underlying immutable seed object is never deleted, only the manifest pointer
      // moved, so this is a direct manifest write rather than a new collection version.
      if (originalPortsEntry && persistenceModule) {
        const { manifest: current, metadata } =
          await persistenceModule.persistence.readManifest()
        await persistenceModule.persistence.writeManifest({
          manifest: {
            ...current,
            datasets: current.datasets.map((entry) =>
              entry.dataset === 'ports' ? originalPortsEntry : entry
            )
          },
          expectedEtag: metadata.etag
        })
      }
      vi.unstubAllEnvs()
    })

    test('health and readiness succeed', async () => {
      const health = await server.inject({ method: 'GET', url: '/health' })
      expect(health.statusCode).toBe(200)
      expect(health.result.status).toBe('ok')

      const readiness = await server.inject({
        method: 'GET',
        url: '/health/ready'
      })
      expect(readiness.statusCode).toBe(200)
      expect(readiness.result.ready).toBe(true)
    })

    test('manifest retrieval succeeds and repeats as a bodyless 304', async () => {
      const first = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/manifest',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })

      expect(first.statusCode).toBe(200)
      expect(first.headers.etag).toBeTruthy()
      expect(first.headers['x-cdp-request-id']).toBeTruthy()
      expect(JSON.stringify(first.result)).not.toMatch(
        /mmo-cr-reference-data-service\/reference-data/
      )
      const portsEntry = first.result.datasets.find(
        (entry) => entry.dataset === 'ports'
      )
      expect(portsEntry).toBeTruthy()

      const second = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/manifest',
        headers: {
          authorization: `Bearer ${READ_TOKEN}`,
          'if-none-match': first.headers.etag
        }
      })
      expect(second.statusCode).toBe(304)
      expect(second.payload).toBe('')
      expect(second.headers.etag).toBe(first.headers.etag)
      expect(second.headers['x-cdp-request-id']).toBeTruthy()
    })

    test('representative read APIs succeed for every implemented domain', async () => {
      const authHeaders = { authorization: `Bearer ${READ_TOKEN}` }

      const vessels = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/vessels',
        headers: authHeaders
      })
      expect(vessels.statusCode).toBe(200)
      expect(vessels.result.items[0].id).toMatch(/^[0-9a-f-]{36}$/i)
      expect(vessels.result.items[0]).toMatchObject({
        administration: 'England',
        adminPort: { code: 'GBPLY', name: 'Plymouth' },
        pln: 'PH1234',
        displayName: 'ACHILLES PH1234'
      })

      const filtered = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/vessels?administration=England&administration=Wales&status=active&adminPort=plym&sort=-pln&limit=10',
        headers: authHeaders
      })
      expect(filtered.statusCode).toBe(200)
      expect(filtered.result.items.map((item) => item.pln)).toContain('PH1234')
      expect(filtered.result.limit).toBe(10)
      expect(filtered.result.total).toBeGreaterThanOrEqual(1)

      const unresolved = await server.inject({
        method: 'GET',
        url: `/api/v1/reference-data/vessels?ids=${vessels.result.items[0].id},99999999-9999-4999-8999-999999999999`,
        headers: authHeaders
      })
      expect(unresolved.result.unresolvedIds).toEqual([
        '99999999-9999-4999-8999-999999999999'
      ])

      const gears = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/gears?view=mobile&vesselLengthMetres=8.5',
        headers: authHeaders
      })
      expect(gears.statusCode).toBe(200)
      expect(gears.result.context.vesselLengthBand).toBe('under-10m')

      const ports = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: authHeaders
      })
      expect(ports.statusCode).toBe(200)
      expect(ports.result.items.some((port) => port.code === 'GB007')).toBe(
        true
      )

      const species = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/species?view=mobile&countryCode=GBR',
        headers: authHeaders
      })
      expect(species.statusCode).toBe(200)
      const cod = species.result.items.find((item) => item.faoCode === 'COD')
      expect(cod.displayName).toBe('Cod')

      const statisticalAreas = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/map/statistical-areas',
        headers: authHeaders
      })
      expect(statisticalAreas.statusCode).toBe(200)
      expect(statisticalAreas.headers['content-type']).toContain(
        'application/geo+json'
      )
      expect(statisticalAreas.result.type).toBe('FeatureCollection')

      const mapPorts = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/map/ports',
        headers: authHeaders
      })
      expect(mapPorts.statusCode).toBe(200)
      expect(mapPorts.result.type).toBe('FeatureCollection')
      expect(
        mapPorts.result.features.some(
          (feature) => feature.properties.code === 'GB007'
        )
      ).toBe(true)
    })

    test('validation-only upload does not change active state', async () => {
      const boundary = '----e2e'
      function multipartBody(fileContent) {
        return [
          `--${boundary}`,
          'Content-Disposition: form-data; name="file"; filename="ports.json"',
          'Content-Type: application/json',
          '',
          fileContent,
          `--${boundary}--`,
          ''
        ].join('\r\n')
      }

      const before = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })

      const validResponse = await server.inject({
        method: 'PUT',
        url: '/api/v1/reference-data/ports?validateOnly=true',
        headers: {
          authorization: `Bearer ${WRITE_TOKEN}`,
          'content-type': `multipart/form-data; boundary=${boundary}`
        },
        payload: multipartBody(
          JSON.stringify({
            dataset: 'ports',
            collectionId: before.result.collectionId,
            schemaVersion: before.result.schemaVersion,
            version: `${TEST_RUN_PREFIX}-validate-only`,
            generatedAt: '2026-01-01T00:00:00Z',
            itemCount: before.result.items.length,
            items: before.result.items
          })
        )
      })
      expect(validResponse.statusCode).toBe(200)
      expect(validResponse.result.valid).toBe(true)

      const invalidResponse = await server.inject({
        method: 'PUT',
        url: '/api/v1/reference-data/ports?validateOnly=true',
        headers: {
          authorization: `Bearer ${WRITE_TOKEN}`,
          'content-type': `multipart/form-data; boundary=${boundary}`
        },
        payload: multipartBody(
          JSON.stringify({
            dataset: 'ports',
            collectionId: before.result.collectionId,
            schemaVersion: before.result.schemaVersion,
            version: `${TEST_RUN_PREFIX}-validate-only-invalid`,
            generatedAt: '2026-01-01T00:00:00Z',
            itemCount: 999,
            items: before.result.items
          })
        )
      })
      expect(invalidResponse.statusCode).toBe(422)
      expect(invalidResponse.result.error).toBeTruthy()

      const after = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(after.headers.etag).toBe(before.headers.etag)
    })

    test('atomic ports replacement activates a new version reflected by the read API', async () => {
      const boundary = '----e2e-replace'
      const before = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      const replacementVersion = `${TEST_RUN_PREFIX}-ports-replacement`
      const renamedPort = 'Plymouth (Step 28 E2E test)'
      replacedPortName = renamedPort
      const replacementItems = before.result.items.map((item, index) =>
        index === 0 ? { ...item, name: renamedPort } : item
      )
      const replacementCollection = JSON.stringify({
        dataset: 'ports',
        collectionId: before.result.collectionId,
        schemaVersion: before.result.schemaVersion,
        version: replacementVersion,
        generatedAt: '2026-01-01T00:00:00Z',
        itemCount: replacementItems.length,
        items: replacementItems
      })
      const multipartBody = [
        `--${boundary}`,
        'Content-Disposition: form-data; name="file"; filename="ports.json"',
        'Content-Type: application/json',
        '',
        replacementCollection,
        `--${boundary}--`,
        ''
      ].join('\r\n')

      // `If-Match` is checked against the manifest entry's deterministic etag, not
      // the per-request `GET` collection ETag (see `getManifestDeterministicEtag`).
      portsEtagBeforeReplacement = await getManifestDeterministicEtag(
        server,
        'ports',
        READ_TOKEN
      )

      const response = await server.inject({
        method: 'PUT',
        url: '/api/v1/reference-data/ports',
        headers: {
          authorization: `Bearer ${WRITE_TOKEN}`,
          'if-match': portsEtagBeforeReplacement,
          'content-type': `multipart/form-data; boundary=${boundary}`
        },
        payload: multipartBody
      })

      expect(response.statusCode).toBe(200)
      expect(response.result.version).toBe(replacementVersion)
      expect(response.headers['cache-control']).toBe('no-store')
      portsEtagAfterReplacement = response.headers.etag
      expect(portsEtagAfterReplacement).not.toBe(portsEtagBeforeReplacement)

      const manifestAfter = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/manifest',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      const portsEntryAfter = manifestAfter.result.datasets.find(
        (entry) => entry.dataset === 'ports'
      )
      expect(portsEntryAfter.version).toBe(replacementVersion)
      const vesselsEntryAfter = manifestAfter.result.datasets.find(
        (entry) => entry.dataset === 'vessels'
      )
      expect(vesselsEntryAfter.version).toBe('local-seed-1')

      const portsAfter = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(
        portsAfter.result.items.some((port) => port.name === renamedPort)
      ).toBe(true)

      const mapPortsAfter = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/map/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(
        mapPortsAfter.result.features.some(
          (feature) => feature.properties.name === renamedPort
        )
      ).toBe(true)
    })

    test('a stale If-Match is rejected and active state is unchanged', async () => {
      const boundary = '----e2e-stale'
      const staleAttempt = JSON.stringify({
        dataset: 'ports',
        collectionId: originalPortsEntry.collectionId,
        schemaVersion: '1.0',
        version: `${TEST_RUN_PREFIX}-ports-stale-attempt`,
        generatedAt: '2026-01-01T00:00:00Z',
        itemCount: 1,
        items: [
          {
            id: '00000000-0000-4000-8000-000000000031',
            code: 'GBPLY',
            name: 'Plymouth',
            countryCode: 'GBR',
            coordinate: { latitude: 50.3661, longitude: -4.1427 },
            active: true
          }
        ]
      })

      const response = await server.inject({
        method: 'PUT',
        url: '/api/v1/reference-data/ports',
        headers: {
          authorization: `Bearer ${WRITE_TOKEN}`,
          'if-match': portsEtagBeforeReplacement,
          'content-type': `multipart/form-data; boundary=${boundary}`
        },
        payload: [
          `--${boundary}`,
          'Content-Disposition: form-data; name="file"; filename="ports.json"',
          'Content-Type: application/json',
          '',
          staleAttempt,
          `--${boundary}--`,
          ''
        ].join('\r\n')
      })

      expect(response.statusCode).toBe(409)
      expect(response.result.error).toBeTruthy()

      const portsAfter = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(
        portsAfter.result.items.some((port) => port.name === replacedPortName)
      ).toBe(true)
    })

    test('a structurally invalid replacement fails and leaves active state safe', async () => {
      const boundary = '----e2e-invalid'
      const invalidReplacement = JSON.stringify({
        dataset: 'ports',
        collectionId: originalPortsEntry.collectionId,
        schemaVersion: '1.0',
        version: `${TEST_RUN_PREFIX}-ports-invalid`,
        generatedAt: '2026-01-01T00:00:00Z',
        itemCount: 5,
        items: []
      })

      const response = await server.inject({
        method: 'PUT',
        url: '/api/v1/reference-data/ports',
        headers: {
          authorization: `Bearer ${WRITE_TOKEN}`,
          'content-type': `multipart/form-data; boundary=${boundary}`
        },
        payload: [
          `--${boundary}`,
          'Content-Disposition: form-data; name="file"; filename="ports.json"',
          'Content-Type: application/json',
          '',
          invalidReplacement,
          `--${boundary}--`,
          ''
        ].join('\r\n')
      })

      expect(response.statusCode).toBe(422)

      const portsAfter = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(
        portsAfter.result.items.some((port) => port.name === replacedPortName)
      ).toBe(true)

      const vessels = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/vessels',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(vessels.statusCode).toBe(200)
    })

    test('restart hydration restores the replacement from Floci, not just memory', async () => {
      await server.stop()
      server = await buildHydratedApp()
      await waitForReadiness(server)

      const ports = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(
        ports.result.items.some((port) => port.name === replacedPortName)
      ).toBe(true)

      const mapPorts = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/map/ports',
        headers: { authorization: `Bearer ${READ_TOKEN}` }
      })
      expect(mapPorts.statusCode).toBe(200)
    })

    test('workforce (staff) tenant tokens are authenticated and authorised by role', async () => {
      const staffRead = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${STAFF_READ_TOKEN}` }
      })
      expect(staffRead.statusCode).toBe(200)

      const staffNoRole = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${STAFF_NO_PERMISSION_TOKEN}` }
      })
      expect(staffNoRole.statusCode).toBe(403)

      const staffWrongAudience = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${STAFF_TOKEN_WITH_USER_AUDIENCE}` }
      })
      expect(staffWrongAudience.statusCode).toBe(401)

      const serialisedLogs = JSON.stringify(capturedLogs)
      expect(serialisedLogs).not.toContain(STAFF_READ_TOKEN)
      expect(serialisedLogs).not.toContain(STAFF_NO_PERMISSION_TOKEN)
    })

    test('vessel CSV export requires the export capability and streams the filtered vessels', async () => {
      const vesselsUrl = '/api/v1/reference-data/vessels'

      const readOnly = await server.inject({
        method: 'GET',
        url: `${vesselsUrl}?format=csv`,
        headers: { authorization: `Bearer ${STAFF_READ_TOKEN}` }
      })
      expect(readOnly.statusCode).toBe(403)
      expect(readOnly.headers['content-type']).not.toMatch(/csv/)

      const exported = await server.inject({
        method: 'GET',
        url: `${vesselsUrl}?format=csv&status=inactive&sort=name&offset=1&limit=1`,
        headers: { authorization: `Bearer ${STAFF_EXPORT_TOKEN}` }
      })
      expect(exported.statusCode).toBe(200)
      expect(exported.headers['content-type']).toBe('text/csv; charset=utf-8')
      expect(exported.headers['content-disposition']).toMatch(
        /^attachment; filename="vessels-\d{4}-\d{2}-\d{2}\.csv"$/
      )
      expect(exported.headers['cache-control']).toBe('no-store')
      expect(exported.headers.etag).toBeUndefined()
      const [header, ...rows] = exported.payload.trimEnd().split('\r\n')
      expect(header).toBe(
        'Vessel,PLN,RSS,Administration,Admin port,Port code,CFR number,Status'
      )
      expect(rows.every((row) => row.endsWith(',Inactive'))).toBe(true)

      const unsupported = await server.inject({
        method: 'GET',
        url: `${vesselsUrl}?format=xml`,
        headers: { authorization: `Bearer ${STAFF_EXPORT_TOKEN}` }
      })
      expect(unsupported.statusCode).toBe(400)

      expect(JSON.stringify(capturedLogs)).not.toContain(STAFF_EXPORT_TOKEN)
    })

    test('authorisation matrix: user read, staff without capability, staff with read and staff with export', async () => {
      const base = '/api/v1/reference-data'
      const readRoutes = [
        `${base}/manifest`,
        `${base}/vessels`,
        `${base}/gears`,
        `${base}/ports`,
        `${base}/species`,
        `${base}/map/land`,
        `${base}/map/statistical-areas`,
        `${base}/map/ports`
      ]
      const actors = [
        { token: READ_TOKEN, readStatus: 200, exportStatus: 403 },
        {
          token: STAFF_NO_PERMISSION_TOKEN,
          readStatus: 403,
          exportStatus: 403
        },
        { token: STAFF_READ_TOKEN, readStatus: 200, exportStatus: 403 },
        { token: STAFF_EXPORT_TOKEN, readStatus: 200, exportStatus: 200 }
      ]

      for (const { token, readStatus, exportStatus } of actors) {
        for (const url of readRoutes) {
          const response = await server.inject({
            method: 'GET',
            url,
            headers: { authorization: `Bearer ${token}` }
          })
          expect(response.statusCode, url).toBe(readStatus)
        }
        const exported = await server.inject({
          method: 'GET',
          url: `${base}/vessels?format=csv`,
          headers: { authorization: `Bearer ${token}` }
        })
        expect(exported.statusCode, 'vessels?format=csv').toBe(exportStatus)
      }

      // A read-only user and a staff principal holding only read/export cannot upload.
      for (const token of [READ_TOKEN, STAFF_READ_TOKEN, STAFF_EXPORT_TOKEN]) {
        const upload = await server.inject({
          method: 'PUT',
          url: `${base}/ports?validateOnly=true`,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'multipart/form-data; boundary=x'
          },
          payload: '--x--'
        })
        expect(upload.statusCode).toBe(403)
      }
    })

    test('security and logging smoke checks', async () => {
      const noAuth = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports'
      })
      expect(noAuth.statusCode).toBe(401)

      // A legacy-style opaque credential (never a signed Entra JWT) must be
      // rejected outright — proves there is no mock-authentication fallback.
      const legacyMockCredential = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${LEGACY_MOCK_TOKEN}` }
      })
      expect(legacyMockCredential.statusCode).toBe(401)

      const readOnlyAttemptingWrite = await server.inject({
        method: 'PUT',
        url: '/api/v1/reference-data/ports?validateOnly=true',
        headers: {
          authorization: `Bearer ${READ_TOKEN}`,
          'content-type': 'multipart/form-data; boundary=----unused'
        },
        payload: [
          '------unused',
          'Content-Disposition: form-data; name="file"; filename="ports.json"',
          'Content-Type: application/json',
          '',
          '{}',
          '------unused--',
          ''
        ].join('\r\n')
      })
      expect(readOnlyAttemptingWrite.statusCode).toBe(403)

      const noPermission = await server.inject({
        method: 'GET',
        url: '/api/v1/reference-data/ports',
        headers: { authorization: `Bearer ${NO_PERMISSION_TOKEN}` }
      })
      expect(noPermission.statusCode).toBe(403)

      const serialisedLogs = JSON.stringify(capturedLogs)
      expect(serialisedLogs).not.toContain(WRITE_TOKEN)
      expect(serialisedLogs).not.toContain(READ_TOKEN)
      expect(serialisedLogs).not.toContain(LEGACY_MOCK_TOKEN)
      expect(serialisedLogs).not.toContain(DUMMY_AWS_SECRET)
    })
  }
)
