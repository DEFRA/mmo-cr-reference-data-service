#!/usr/bin/env node
// Manual-testing companion for docs/manual-testing.md §2. Starts two tiny local
// HTTP stub servers implementing the real Entra External ID OIDC discovery/JWKS
// contract and the real User Profile Service `/user-roles`/`/role-definitions`
// contract (the same contracts exercised for real by
// src/e2e/reference-data-service.e2e.test.js), signs three real RS256 JWTs for a
// reader/writer/no-permission identity, and prints the exact `export` lines
// needed to configure and run the app against them. Never a mock authentication
// bypass — the app's real Entra token authenticator and User Profile Service
// client validate these exactly as they would a production token.

import { createServer } from 'node:http'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

const ENTRA_PORT = 4598
const USER_PROFILE_SERVICE_PORT = 4599
const ENTRA_ISSUER = 'https://login.example.com/manual-testing-tenant/v2.0'
const ENTRA_AUDIENCE = 'api://manual-testing-reference-data-service'
const ENTRA_IDENTIFIER_CLAIM = 'oid'
const AUTHORIZATION_SERVICE_ID = 'reference-data-service'
const READ_CAPABILITY = 'reference-data.read'
const UPLOAD_CAPABILITY = 'reference-data.upload'
const EXPORT_CAPABILITY = 'reference-data.export'
// User Profile Service role entries are `{vesselId}--{roleName}`; the service
// ignores the vessel part and resolves `roleName` in the role definitions.
const READ_ROLE_ENTRY = 'PH1234--Observer'
const UPLOAD_ROLE_ENTRY = 'PH1234--DataAdmin'
const EXPORT_ROLE_ENTRY = 'PH1234--Exporter'
const HTTP_STATUS_OK = 200
const HTTP_STATUS_NOT_FOUND = 404

const ROLES_BY_OID = {
  'local-reader': [READ_ROLE_ENTRY],
  'local-writer': [READ_ROLE_ENTRY, UPLOAD_ROLE_ENTRY],
  'local-exporter': [READ_ROLE_ENTRY, EXPORT_ROLE_ENTRY],
  'local-none': []
}

const ROLE_DEFINITIONS = [
  { roleId: 'Observer', capabilityIds: [READ_CAPABILITY] },
  { roleId: 'DataAdmin', capabilityIds: [READ_CAPABILITY, UPLOAD_CAPABILITY] },
  { roleId: 'Exporter', capabilityIds: [READ_CAPABILITY, EXPORT_CAPABILITY] }
]

const { publicKey, privateKey } = await generateKeyPair('RS256', {
  extractable: true
})
const jwk = await exportJWK(publicKey)
jwk.kid = 'manual-testing-key-1'
jwk.use = 'sig'
jwk.alg = 'RS256'

async function signActorToken(oid) {
  return new SignJWT({ [ENTRA_IDENTIFIER_CLAIM]: oid })
    .setProtectedHeader({ alg: 'RS256', kid: jwk.kid })
    .setIssuedAt()
    .setIssuer(ENTRA_ISSUER)
    .setAudience(ENTRA_AUDIENCE)
    .setExpirationTime('12h')
    .sign(privateKey)
}

createServer((request, response) => {
  if (request.url === '/.well-known/openid-configuration') {
    response.writeHead(HTTP_STATUS_OK, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        jwks_uri: `http://localhost:${ENTRA_PORT}/discovery/keys`
      })
    )
    return
  }
  if (request.url === '/discovery/keys') {
    response.writeHead(HTTP_STATUS_OK, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ keys: [jwk] }))
    return
  }
  response.writeHead(HTTP_STATUS_NOT_FOUND).end()
}).listen(ENTRA_PORT)

createServer((request, response) => {
  if (request.url === '/role-definitions') {
    response.writeHead(HTTP_STATUS_OK, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        schemaVersion: '1.0',
        definitionsVersion: 'manual-testing-1',
        serviceId: AUTHORIZATION_SERVICE_ID,
        updatedAt: new Date().toISOString(),
        roles: ROLE_DEFINITIONS
      })
    )
    return
  }
  const match = request.url?.match(/^\/user-roles\/([^/?]+)/)
  const oid = match ? decodeURIComponent(match[1]) : null
  const roles = oid ? ROLES_BY_OID[oid] : undefined
  if (!roles) {
    response.writeHead(HTTP_STATUS_NOT_FOUND).end()
    return
  }
  response.writeHead(HTTP_STATUS_OK, { 'content-type': 'application/json' })
  response.end(
    JSON.stringify({
      schemaVersion: '1.0',
      definitionsVersion: 'manual-testing-1',
      userId: oid,
      roles
    })
  )
}).listen(USER_PROFILE_SERVICE_PORT)

const readToken = await signActorToken('local-reader')
const writeToken = await signActorToken('local-writer')
const exportToken = await signActorToken('local-exporter')
const noPermissionToken = await signActorToken('local-none')

console.log(`
Entra OIDC discovery stub listening on http://localhost:${ENTRA_PORT}
User Profile Service stub listening on http://localhost:${USER_PROFILE_SERVICE_PORT}

Paste the following into the terminal where you'll run "npm run dev", then (re)start the app:

export ENTRA_USER_ISSUER=${ENTRA_ISSUER}
export ENTRA_USER_AUDIENCE=${ENTRA_AUDIENCE}
export ENTRA_USER_OIDC_METADATA_URL=http://localhost:${ENTRA_PORT}/.well-known/openid-configuration
export ENTRA_USER_ID_CLAIM=${ENTRA_IDENTIFIER_CLAIM}
export AUTHORIZATION_SERVICE_ID=${AUTHORIZATION_SERVICE_ID}
export AUTHORIZATION_USER_ROLES_URL_TEMPLATE=http://localhost:${USER_PROFILE_SERVICE_PORT}/user-roles/{entraObjectId}
export AUTHORIZATION_ROLE_DEFINITIONS_URL=http://localhost:${USER_PROFILE_SERVICE_PORT}/role-definitions

export READ_TOKEN=${readToken}
export WRITE_TOKEN=${writeToken}
export EXPORT_TOKEN=${exportToken}
export NO_PERMISSION_TOKEN=${noPermissionToken}
export BASE_URL=http://localhost:3001

(stub servers running — press Ctrl+C here to stop)
`)
