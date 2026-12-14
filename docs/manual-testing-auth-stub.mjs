#!/usr/bin/env node
// Manual-testing companion for docs/manual-testing.md §2. Starts three tiny local
// HTTP stub servers: two implementing the real Entra OIDC discovery/JWKS contract
// (the customer "user" tenant and the workforce "staff" tenant, each with its own
// issuer, audience and signing key) and one implementing the real User Profile
// Service `/user-roles`/`/role-definitions` contract (the same contracts exercised
// for real by src/e2e/reference-data-service.e2e.test.js). It signs real RS256 JWTs
// for user and staff identities (plus two deliberately bad tokens) and prints the
// exact `export` lines needed to configure and run the app against them. Never a
// mock authentication bypass — the app's real Entra token authenticators and User
// Profile Service client validate these exactly as they would a production token.

import { createServer } from 'node:http'
import { SignJWT, exportJWK, generateKeyPair } from 'jose'

const ENTRA_PORT = 4598
const ENTRA_STAFF_PORT = 4597
const USER_PROFILE_SERVICE_PORT = 4599
const ENTRA_ISSUER = 'https://login.example.com/manual-testing-tenant/v2.0'
const ENTRA_AUDIENCE = 'api://manual-testing-reference-data-service'
const ENTRA_STAFF_ISSUER =
  'https://staff.example.com/manual-testing-staff-tenant/v2.0'
const ENTRA_STAFF_AUDIENCE = 'api://manual-testing-reference-data-service-staff'
const UNKNOWN_ISSUER = 'https://rogue.example.com/not-a-trusted-tenant/v2.0'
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
// Staff have no vessel: the vessel part of the role entry is a placeholder that the
// service ignores.
const STAFF_READ_ROLE_ENTRY = 'admin--Observer'
const STAFF_EXPORT_ROLE_ENTRY = 'admin--Exporter'
const HTTP_STATUS_OK = 200
const HTTP_STATUS_NOT_FOUND = 404

const ROLES_BY_OID = {
  'local-reader': [READ_ROLE_ENTRY],
  'local-writer': [READ_ROLE_ENTRY, UPLOAD_ROLE_ENTRY],
  'local-exporter': [READ_ROLE_ENTRY, EXPORT_ROLE_ENTRY],
  'local-none': [],
  'staff-reader': [STAFF_READ_ROLE_ENTRY],
  'staff-exporter': [STAFF_EXPORT_ROLE_ENTRY],
  'staff-none': []
}

const ROLE_DEFINITIONS = [
  { roleId: 'Observer', capabilityIds: [READ_CAPABILITY] },
  { roleId: 'DataAdmin', capabilityIds: [READ_CAPABILITY, UPLOAD_CAPABILITY] },
  { roleId: 'Exporter', capabilityIds: [READ_CAPABILITY, EXPORT_CAPABILITY] }
]

// One OIDC discovery/JWKS stub per tenant, each with its own signing key, so a token
// from one tenant can never validate against the other tenant's keys.
async function createTenantStub({ port, kid }) {
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true
  })
  const jwk = await exportJWK(publicKey)
  jwk.kid = kid
  jwk.use = 'sig'
  jwk.alg = 'RS256'

  createServer((request, response) => {
    if (request.url === '/.well-known/openid-configuration') {
      response.writeHead(HTTP_STATUS_OK, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({ jwks_uri: `http://localhost:${port}/discovery/keys` })
      )
      return
    }
    if (request.url === '/discovery/keys') {
      response.writeHead(HTTP_STATUS_OK, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ keys: [jwk] }))
      return
    }
    response.writeHead(HTTP_STATUS_NOT_FOUND).end()
  }).listen(port)

  return (oid, { issuer, audience }) =>
    new SignJWT({ [ENTRA_IDENTIFIER_CLAIM]: oid })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuedAt()
      .setIssuer(issuer)
      .setAudience(audience)
      .setExpirationTime('12h')
      .sign(privateKey)
}

const signUserTenantToken = await createTenantStub({
  port: ENTRA_PORT,
  kid: 'manual-testing-key-1'
})
const signStaffTenantToken = await createTenantStub({
  port: ENTRA_STAFF_PORT,
  kid: 'manual-testing-staff-key-1'
})

const userClaims = { issuer: ENTRA_ISSUER, audience: ENTRA_AUDIENCE }
const staffClaims = {
  issuer: ENTRA_STAFF_ISSUER,
  audience: ENTRA_STAFF_AUDIENCE
}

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

const readToken = await signUserTenantToken('local-reader', userClaims)
const writeToken = await signUserTenantToken('local-writer', userClaims)
const exportToken = await signUserTenantToken('local-exporter', userClaims)
const noPermissionToken = await signUserTenantToken('local-none', userClaims)
const staffReadToken = await signStaffTenantToken('staff-reader', staffClaims)
const staffExportToken = await signStaffTenantToken(
  'staff-exporter',
  staffClaims
)
const staffNoRolesToken = await signStaffTenantToken('staff-none', staffClaims)
// Valid signature and claims for the staff tenant, but the audience is the user
// tenant's: expect 401.
const staffWrongAudienceToken = await signStaffTenantToken('staff-reader', {
  issuer: ENTRA_STAFF_ISSUER,
  audience: ENTRA_AUDIENCE
})
// Signed with a real key but issued by a tenant the service does not trust: expect 401.
const unknownIssuerToken = await signStaffTenantToken('staff-reader', {
  issuer: UNKNOWN_ISSUER,
  audience: ENTRA_AUDIENCE
})

console.log(`
Entra user (customer) tenant OIDC stub listening on http://localhost:${ENTRA_PORT}
Entra staff (workforce) tenant OIDC stub listening on http://localhost:${ENTRA_STAFF_PORT}
User Profile Service stub listening on http://localhost:${USER_PROFILE_SERVICE_PORT}

Paste the following into the terminal where you'll run "npm run dev", then (re)start the app:

export ENTRA_USER_ISSUER=${ENTRA_ISSUER}
export ENTRA_USER_AUDIENCE=${ENTRA_AUDIENCE}
export ENTRA_USER_OIDC_METADATA_URL=http://localhost:${ENTRA_PORT}/.well-known/openid-configuration
export ENTRA_USER_ID_CLAIM=${ENTRA_IDENTIFIER_CLAIM}
export ENTRA_STAFF_ISSUER=${ENTRA_STAFF_ISSUER}
export ENTRA_STAFF_AUDIENCE=${ENTRA_STAFF_AUDIENCE}
export ENTRA_STAFF_OIDC_METADATA_URL=http://localhost:${ENTRA_STAFF_PORT}/.well-known/openid-configuration
export AUTHORIZATION_SERVICE_ID=${AUTHORIZATION_SERVICE_ID}
export AUTHORIZATION_USER_ROLES_URL_TEMPLATE=http://localhost:${USER_PROFILE_SERVICE_PORT}/user-roles/{entraObjectId}
export AUTHORIZATION_ROLE_DEFINITIONS_URL=http://localhost:${USER_PROFILE_SERVICE_PORT}/role-definitions

export READ_TOKEN=${readToken}
export WRITE_TOKEN=${writeToken}
export EXPORT_TOKEN=${exportToken}
export NO_PERMISSION_TOKEN=${noPermissionToken}
export STAFF_READ_TOKEN=${staffReadToken}
export STAFF_EXPORT_TOKEN=${staffExportToken}
export STAFF_NO_ROLES_TOKEN=${staffNoRolesToken}
export STAFF_WRONG_AUDIENCE_TOKEN=${staffWrongAudienceToken}
export UNKNOWN_ISSUER_TOKEN=${unknownIssuerToken}
export BASE_URL=http://localhost:3001

(stub servers running — press Ctrl+C here to stop)
`)
