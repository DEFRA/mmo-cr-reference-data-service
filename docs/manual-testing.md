# Manual Local Testing — Terminal Commands

A copy-paste terminal walkthrough for exercising every endpoint of the Reference Data Service
against real local storage (Floci) and real local seed data. See
[api-reference.md](./api-reference.md) for the full contract these commands exercise.

All commands assume `bash`/`zsh` and are run from the repository root. GUIDs below are taken
from the committed local seed data under
[resources/reference-data/seed](../resources/reference-data/seed).

- [1. Start the service](#1-start-the-service)
- [1a. Configuring .env for manual testing](#1a-configuring-env-for-manual-testing)
- [2. Start a local authentication stub (required for authenticated routes)](#2-start-a-local-authentication-stub-required-for-authenticated-routes)
- [3. Health and readiness (no auth)](#3-health-and-readiness-no-auth)
- [3a. OpenAPI specification (no auth)](#3a-openapi-specification-no-auth)
- [4. Manifest](#4-manifest)
- [5. Vessels](#5-vessels)
- [6. Gears](#6-gears)
- [7. Ports](#7-ports)
- [8. Species](#8-species)
- [9. Map land](#9-map-land)
- [10. Map statistical areas](#10-map-statistical-areas)
- [11. Map ports (derived)](#11-map-ports-derived)
- [12. Validation-only upload](#12-validation-only-upload)
- [13. Atomic collection replacement](#13-atomic-collection-replacement)
- [14. Error-path checks](#14-error-path-checks)
- [14a. Staff (workforce) tenant checks](#14a-staff-workforce-tenant-checks)
- [15. Shut everything down](#15-shut-everything-down)

## 1. Start the service

Start Floci (the local S3-compatible emulator) and wait for it to be healthy, then bootstrap the
committed seed data into it, then start the app:

```bash
# 1a. Start Floci (S3 emulator) in the background
npm run floci:up

# 1b. Load the committed seed collections + manifest into Floci
npm run reference-data:bootstrap

# 1c. Start the app (separate terminal, stays in the foreground)
npm run dev
```

The app listens on `http://localhost:3001`. Confirm the manifest was bootstrapped:

```bash
npm run floci:manifest
```

## 1a. Configuring .env for manual testing

Copy [.env.sample](../.env.sample) to `.env` at the repository root, then change only the values
below — everything else in `.env.sample` already matches Floci/local defaults and doesn't need to
change:

| Variable                                                                                                  | `.env.sample` value             | Change to (manual testing)                   | Why                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AWS_ACCESS_KEY_ID`                                                                                       | `required`                      | `test`                                       | Floci accepts any static credential; `test` matches [compose/aws.env](../compose/aws.env)                                                                                                                                                                                     |
| `AWS_SECRET_ACCESS_KEY`                                                                                   | `required`                      | `test`                                       | Same as above                                                                                                                                                                                                                                                                 |
| `ENTRA_USER_ISSUER`, `ENTRA_USER_AUDIENCE`, `ENTRA_USER_OIDC_METADATA_URL`, `ENTRA_USER_ID_CLAIM`         | _(empty)_                       | values printed by the stub script            | Must match the local Entra OIDC stub from [§2](#2-start-a-local-authentication-stub-required-for-authenticated-routes), or every authenticated request fails                                                                                                                  |
| `ENTRA_STAFF_ISSUER`, `ENTRA_STAFF_AUDIENCE`, `ENTRA_STAFF_OIDC_METADATA_URL`                             | _(empty)_                       | values printed by the stub script (optional) | The workforce (staff) tenant used by the Admin UI. All three or none: with none set, staff access is disabled and staff tokens get `401`; a partial set, or an issuer equal to `ENTRA_USER_ISSUER`, fails startup. Required to run [§14a](#14a-staff-workforce-tenant-checks) |
| `AUTHORIZATION_SERVICE_ID`, `AUTHORIZATION_USER_ROLES_URL_TEMPLATE`, `AUTHORIZATION_ROLE_DEFINITIONS_URL` | _(empty)_                       | values printed by the stub script            | Must point at the local User Profile Service stub from [§2](#2-start-a-local-authentication-stub-required-for-authenticated-routes), or every authorization check fails closed (503)                                                                                          |
| `AWS_ENDPOINT_URL`                                                                                        | `http://localhost:4566`         | _(no change)_                                | Matches Floci's exposed port in [compose.yml](../compose.yml)                                                                                                                                                                                                                 |
| `S3_FORCE_PATH_STYLE`                                                                                     | `true`                          | _(no change)_                                | Required by Floci                                                                                                                                                                                                                                                             |
| `AWS_REGION`                                                                                              | `eu-west-2`                     | _(no change)_                                | Matches `compose/aws.env`                                                                                                                                                                                                                                                     |
| `REFERENCE_DATA_BUCKET`                                                                                   | `mmo-cr-reference-data-service` | _(no change)_                                | Matches the default the `floci:*`/bootstrap scripts use                                                                                                                                                                                                                       |
| `PORT` / `HOST`                                                                                           | `3001` / `0.0.0.0`              | _(no change)_                                | Matches `npm run dev` and the `$BASE_URL` used throughout this document                                                                                                                                                                                                       |
| Everything else                                                                                           | defaults                        | _(no change)_                                | `LOG_*`, `REFERENCE_DATA_REFRESH_*`, `HEALTH_*`, `METRICS_ENABLED`, `AUDIT_ENABLED` are all fine as-is                                                                                                                                                                        |

`node --env-file-if-exists=.env` (used by `npm run dev`/`server:watch`) picks up `.env`
automatically — no extra flag or export needed once it's in place.

## 2. Start a local authentication stub (required for authenticated routes)

Every route except `/health*` requires a `Bearer` token from a trusted Microsoft Entra tenant —
the customer (user) tenant, or the workforce (staff) tenant used by the Admin UI when configured —
validated against that tenant's real OIDC discovery/JWKS endpoint, plus a role granted by the real
User Profile Service (`/user-roles`/`/role-definitions`) — there is no built-in auth bypass. Staff
and users are authorised by exactly the same roles and capabilities. For manual local testing, run
the committed companion script, which starts three stub servers (a user-tenant OIDC stub, a
separate staff-tenant OIDC stub with its own issuer, audience and signing key, and a User Profile
Service stub serving the same real contracts
[`src/e2e/reference-data-service.e2e.test.js`](../src/e2e/reference-data-service.e2e.test.js)
exercises), signs real RS256 JWTs for the identities below, and prints the exact `export` lines
needed:

| Token                        | Tenant | Identity (`oid`) | Capabilities                              |
| ---------------------------- | ------ | ---------------- | ----------------------------------------- |
| `READ_TOKEN`                 | user   | `local-reader`   | `reference-data.read`                     |
| `WRITE_TOKEN`                | user   | `local-writer`   | `reference-data.read`, `.upload`          |
| `EXPORT_TOKEN`               | user   | `local-exporter` | `reference-data.read`, `.export`          |
| `NO_PERMISSION_TOKEN`        | user   | `local-none`     | none (valid token, no roles)              |
| `STAFF_READ_TOKEN`           | staff  | `staff-reader`   | `reference-data.read` (`admin--Observer`) |
| `STAFF_EXPORT_TOKEN`         | staff  | `staff-exporter` | `reference-data.read`, `.export`          |
| `STAFF_NO_ROLES_TOKEN`       | staff  | `staff-none`     | none (valid token, no roles)              |
| `STAFF_WRONG_AUDIENCE_TOKEN` | staff  | `staff-reader`   | rejected: audience is the user tenant's   |
| `UNKNOWN_ISSUER_TOKEN`       | rogue  | `staff-reader`   | rejected: issuer is not a trusted tenant  |

Staff have no vessel, so their User Profile Service role entries use a placeholder vessel part
(`admin--Observer`); the service ignores it.

```bash
# 2a. In a separate terminal: start both stub servers and print the exports below
node docs/manual-testing-auth-stub.mjs
```

```bash
# 2b. In the terminal where the app runs: paste the printed exports, then (re)start
export ENTRA_USER_ISSUER=https://login.example.com/manual-testing-tenant/v2.0
export ENTRA_USER_AUDIENCE=api://manual-testing-reference-data-service
export ENTRA_USER_OIDC_METADATA_URL=http://localhost:4598/.well-known/openid-configuration
export ENTRA_USER_ID_CLAIM=oid
export ENTRA_STAFF_ISSUER=https://staff.example.com/manual-testing-staff-tenant/v2.0
export ENTRA_STAFF_AUDIENCE=api://manual-testing-reference-data-service-staff
export ENTRA_STAFF_OIDC_METADATA_URL=http://localhost:4597/.well-known/openid-configuration
export AUTHORIZATION_SERVICE_ID=reference-data-service
export AUTHORIZATION_USER_ROLES_URL_TEMPLATE=http://localhost:4599/user-roles/{entraObjectId}
export AUTHORIZATION_ROLE_DEFINITIONS_URL=http://localhost:4599/role-definitions
npm run dev
```

The script also prints the token exports from the table above (real signed JWTs, not opaque
strings) and a `BASE_URL` export — paste those into the same terminal used for the `curl` commands
below:

```bash
# (copied from the script's output — yours will differ on every run)
export READ_TOKEN=eyJhbGciOiJSUzI1NiIs...
export WRITE_TOKEN=eyJhbGciOiJSUzI1NiIs...
export EXPORT_TOKEN=eyJhbGciOiJSUzI1NiIs...
export NO_PERMISSION_TOKEN=eyJhbGciOiJSUzI1NiIs...
export STAFF_READ_TOKEN=eyJhbGciOiJSUzI1NiIs...
export STAFF_EXPORT_TOKEN=eyJhbGciOiJSUzI1NiIs...
export STAFF_NO_ROLES_TOKEN=eyJhbGciOiJSUzI1NiIs...
export STAFF_WRONG_AUDIENCE_TOKEN=eyJhbGciOiJSUzI1NiIs...
export UNKNOWN_ISSUER_TOKEN=eyJhbGciOiJSUzI1NiIs...
export BASE_URL=http://localhost:3001
```

## 3. Health and readiness (no auth)

```bash
curl -s "$BASE_URL/health" | jq
curl -s "$BASE_URL/health/ready" | jq
curl -s "$BASE_URL/health/dependencies" | jq
```

## 3a. OpenAPI specification (no auth)

`GET /openapi.json` and `GET /openapi.yaml` serve this service's own
[OpenAPI 3.1 contract](../src/openapi/openapi.yaml) live — no `Authorization` header required,
same as the health routes above:

```bash
# Parsed JSON — confirm it is this service's own contract
curl -s "$BASE_URL/openapi.json" | jq '{openapi, title: .info.title}'

# Raw YAML (exactly the committed src/openapi/openapi.yaml file)
curl -s "$BASE_URL/openapi.yaml" | head -5

# Confirm no token is required (still 200, not 401)
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/openapi.json"
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/openapi.yaml"

# Cross-check every documented path actually responds — spot-check a few
curl -s "$BASE_URL/openapi.json" | jq -r '.paths | keys[]'

# Optional: validate the live document against the OpenAPI 3.1 meta-schema
# (same check as `npm run openapi:validate`, but against the running service)
curl -s "$BASE_URL/openapi.json" -o /tmp/openapi.json
npx --yes -p @seriousme/openapi-schema-validator validate-api /tmp/openapi.json
```

## 4. Manifest

```bash
# All datasets
curl -s "$BASE_URL/api/v1/reference-data/manifest" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Filtered by include
curl -s "$BASE_URL/api/v1/reference-data/manifest?include=vessels,ports" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Conditional request (re-run with the ETag from the previous response)
ETAG=$(curl -s -D - -o /dev/null "$BASE_URL/api/v1/reference-data/manifest" \
  -H "Authorization: Bearer $READ_TOKEN" | grep -i '^etag:' | cut -d' ' -f2 | tr -d '\r')
curl -s -D - -o /dev/null "$BASE_URL/api/v1/reference-data/manifest" \
  -H "Authorization: Bearer $READ_TOKEN" \
  -H "If-None-Match: $ETAG"   # expect 304
```

## 5. Vessels

```bash
VESSEL_ID=00000000-0000-4000-8000-000000000011

# Collection (one enriched representation: stored fields plus derived pln, cfr, displayName
# and adminPort.name — adminPort.name is null when the code is not in the ports dataset)
curl -s "$BASE_URL/api/v1/reference-data/vessels" \
  -H "Authorization: Bearer $READ_TOKEN" | jq '.items[] | {name, pln, cfr, displayName, administration, adminPort}'

# Item (view is accepted but ignored on vessels: both calls return the same enriched record)
curl -s "$BASE_URL/api/v1/reference-data/vessels/$VESSEL_ID" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/vessels/$VESSEL_ID?view=mobile" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Free-text search
curl -s "$BASE_URL/api/v1/reference-data/vessels?query=achilles" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Exact-match filters
curl -s "$BASE_URL/api/v1/reference-data/vessels?cfr=GBR000A1234" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/vessels?mmsi=232001234" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/vessels?ids=$VESSEL_ID" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Inactive, sorting, pagination
curl -s "$BASE_URL/api/v1/reference-data/vessels?includeInactive=true" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/vessels?sort=-lengthOverallMetres" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/vessels?offset=0&limit=1" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Admin UI filters and sorts (repeatable administration/status; AND across parameters)
curl -s "$BASE_URL/api/v1/reference-data/vessels?administration=Wales&administration=Scotland&status=active&sort=-pln&limit=10" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/vessels?status=inactive&adminPort=padstow&limit=10" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/vessels?pln=ph1234&name=achil" \
  -H "Authorization: Bearer $READ_TOKEN" | jq '{total}'

# Resolve ids; unknown valid GUIDs are listed in "unresolvedIds"
curl -s "$BASE_URL/api/v1/reference-data/vessels?ids=$VESSEL_ID,99999999-9999-4999-8999-999999999999" \
  -H "Authorization: Bearer $READ_TOKEN" | jq '{total, unresolvedIds}'

# CSV export (needs reference-data.export; the same filters/sort as the JSON query;
# offset/limit are ignored and every match is exported). Expect 200, `content-type: text/csv`,
# `content-disposition: attachment; filename="vessels-<YYYY-MM-DD>.csv"`, `cache-control: no-store`
# (no ETag) and this header row:
#   Vessel,PLN,RSS,Administration,Admin port,Port code,CFR number,Status
curl -s -D - "$BASE_URL/api/v1/reference-data/vessels?format=csv&status=inactive&sort=name" \
  -H "Authorization: Bearer $EXPORT_TOKEN"

# 403 — a read-only token cannot export; 400 — only format=csv is supported
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels?format=csv" \
  -H "Authorization: Bearer $READ_TOKEN"
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels?format=xml" \
  -H "Authorization: Bearer $EXPORT_TOKEN"
```

## 6. Gears

> The canonical (default) response below now embeds a resolved `category` object on each item and a
> resolved `measurement` object on each `applicableCharacteristics[]` entry — check the first `curl`
> command's output for `.items[0].category` and `.items[0].applicableCharacteristics[0].measurement`.
> `categoryId`/`characteristicId` and the mobile view (`?view=mobile`) are unchanged.

```bash
GEAR_ID=00000000-0000-4000-8000-000000000025

curl -s "$BASE_URL/api/v1/reference-data/gears" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Item (canonical and mobile views)
curl -s "$BASE_URL/api/v1/reference-data/gears/$GEAR_ID" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/gears/$GEAR_ID?view=mobile" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

curl -s "$BASE_URL/api/v1/reference-data/gears?query=trawl" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/gears?code=OTB" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/gears?categoryCode=TOWED" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/gears?categoryId=00000000-0000-4000-8000-000000000021" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/gears?pairFishing=false" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Mobile view + vessel-length band context
curl -s "$BASE_URL/api/v1/reference-data/gears?view=mobile&vesselLengthMetres=9.5" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

curl -s "$BASE_URL/api/v1/reference-data/gears?sort=categoryCode&offset=0&limit=10" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
```

## 7. Ports

```bash
PORT_ID=00000000-0000-4000-8000-000000000031

curl -s "$BASE_URL/api/v1/reference-data/ports" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/ports/$PORT_ID" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

curl -s "$BASE_URL/api/v1/reference-data/ports?query=plymouth" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/ports?code=GB007" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/ports?countryCode=GBR" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Radius search (all three of latitude/longitude/radiusKm together)
curl -s "$BASE_URL/api/v1/reference-data/ports?latitude=50.3&longitude=-4.2&radiusKm=10" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

curl -s "$BASE_URL/api/v1/reference-data/ports?sort=name&includeInactive=true" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
```

## 8. Species

```bash
SPECIES_ID=00000000-0000-4000-8000-000000000041

curl -s "$BASE_URL/api/v1/reference-data/species" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/species/$SPECIES_ID" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

curl -s "$BASE_URL/api/v1/reference-data/species?query=cod" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/species?faoCode=COD" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/species?scientificName=Gadus%20morhua" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/species?countryCode=GBR" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/species?languageCode=cy" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# Mobile view with Accept-Language driving displayName resolution
curl -s "$BASE_URL/api/v1/reference-data/species/$SPECIES_ID?view=mobile" \
  -H "Authorization: Bearer $READ_TOKEN" \
  -H "Accept-Language: cy" | jq
```

## 9. Map land

```bash
curl -s "$BASE_URL/api/v1/reference-data/map/land" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/land?query=Looe" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/land?bbox=-6,49,-3,51" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
```

## 10. Map statistical areas

> ⚠️ This dataset serves the raw upstream ArcGIS export unchanged (EPSG:3857 metres, not
> WGS84 degrees — see [ADR 0001](./adr/0001-map-statistical-areas-raw-epsg3857-contract.md)).
> The item id is the raw integer `OBJECTID` (not a GUID), and `bbox`/`code`/`parentCode` are
> **not supported** on this dataset — they return `400 invalid_request`. Use `sub_code` /
> `ICESNAME` instead.

```bash
AREA_OBJECT_ID=25719

curl -s "$BASE_URL/api/v1/reference-data/map/statistical-areas" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/statistical-areas/$AREA_OBJECT_ID" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/statistical-areas?query=27D8" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/statistical-areas?sub_code=27D86" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/statistical-areas?ICESNAME=27D8" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# 400 — bbox/code/parentCode are no longer accepted on this dataset
curl -s "$BASE_URL/api/v1/reference-data/map/statistical-areas?bbox=-5,50,-4,50.5" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
```

## 11. Map ports (derived)

> `map/ports` recognises only `bbox`; `code`, `countryCode`, and `query` are **not** supported
> here (unlike the [Ports](#7-ports) JSON API above) and return `400 invalid_request`.

```bash
curl -s "$BASE_URL/api/v1/reference-data/map/ports" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/ports?bbox=-6,49,-3,51" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# 400 — unsupported query parameter(s) on this derived route
curl -s "$BASE_URL/api/v1/reference-data/map/ports?code=GBPLY" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
```

## 12. Validation-only upload

Requires `reference-data.upload`. Copy a seed collection to a scratch file, tweak it if you want to
see a validation failure, then upload with `validateOnly=true` (never persists):

```bash
cp resources/reference-data/seed/ports.json /tmp/ports-upload.json

curl -s -X PUT "$BASE_URL/api/v1/reference-data/ports?validateOnly=true" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/ports-upload.json;type=application/json" \
  -F "schemaVersion=1.0" \
  -F "version=manual-test-1" | jq

# Vessels: administration must be one of England, Wales, Scotland, Northern Ireland, Isle of Man,
# and adminPort.code (when set) must be an active code in the ports dataset. Use the seed's
# collection version (local-seed-1 -> manual-test-1) so only the rule under test fails.
jq '.version = "manual-test-1"' resources/reference-data/seed/vessels.json > /tmp/vessels-upload.json
curl -s -X PUT "$BASE_URL/api/v1/reference-data/vessels?validateOnly=true" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/vessels-upload.json;type=application/json" \
  -F "schemaVersion=1.0" -F "version=manual-test-1" | jq   # expect 200 "valid": true

# 422 schema_validation_failed — details[].code "invalid_enum_value" (administration "Jersey")
jq '.version = "manual-test-1" | .items[0].administration = "Jersey"' \
  resources/reference-data/seed/vessels.json > /tmp/vessels-bad-administration.json
curl -s -X PUT "$BASE_URL/api/v1/reference-data/vessels?validateOnly=true" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/vessels-bad-administration.json;type=application/json" \
  -F "schemaVersion=1.0" -F "version=manual-test-1" | jq

# 422 business_validation_failed — details[].code "unknown_port_code" (adminPort.code not in ports)
jq '.version = "manual-test-1" | .items[0].adminPort.code = "GBXXX"' \
  resources/reference-data/seed/vessels.json > /tmp/vessels-bad-port.json
curl -s -X PUT "$BASE_URL/api/v1/reference-data/vessels?validateOnly=true" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/vessels-bad-port.json;type=application/json" \
  -F "schemaVersion=1.0" -F "version=manual-test-1" | jq

# map-ports can never be uploaded — expect 400 invalid_request
curl -s -X PUT "$BASE_URL/api/v1/reference-data/map-ports?validateOnly=true" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/ports-upload.json;type=application/json" | jq
```

## 13. Atomic collection replacement

```bash
# Bump the version so it's accepted as a new immutable collection
jq '.version = "manual-test-1"' resources/reference-data/seed/ports.json > /tmp/ports-replace.json

curl -s -X PUT "$BASE_URL/api/v1/reference-data/ports" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/ports-replace.json;type=application/json" \
  -F "schemaVersion=1.0" \
  -F "version=manual-test-1" | jq

# Re-uploading the same version + same content again succeeds idempotently
curl -s -X PUT "$BASE_URL/api/v1/reference-data/ports" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/ports-replace.json;type=application/json" \
  -F "schemaVersion=1.0" \
  -F "version=manual-test-1" | jq   # expect "idempotent": true

# Same version + different content -> 409 collection_version_exists
jq '.version = "manual-test-1" | .items[0].name = "CHANGED NAME"' \
  resources/reference-data/seed/ports.json > /tmp/ports-replace-conflict.json
curl -s -X PUT "$BASE_URL/api/v1/reference-data/ports" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/ports-replace-conflict.json;type=application/json" \
  -F "schemaVersion=1.0" \
  -F "version=manual-test-1" | jq

# Optional If-Match precondition (fetch a fresh manifest ETag first)
curl -s "$BASE_URL/api/v1/reference-data/manifest" \
  -H "Authorization: Bearer $READ_TOKEN" | jq '.datasets[] | select(.dataset=="ports")'

# Verify the replacement is now reflected on read + on the derived map-ports layer
curl -s "$BASE_URL/api/v1/reference-data/ports" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
curl -s "$BASE_URL/api/v1/reference-data/map/ports" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
```

## 14. Error-path checks

```bash
# 401 — missing token
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels"

# 401 — invalid token
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels" \
  -H "Authorization: Bearer not-a-real-token"

# 403 — valid token, missing permission
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels" \
  -H "Authorization: Bearer $NO_PERMISSION_TOKEN"

# 403 — read-only token on the CSV export; 400 — unsupported export format
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels?format=csv" \
  -H "Authorization: Bearer $READ_TOKEN"
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels?format=xml" \
  -H "Authorization: Bearer $EXPORT_TOKEN"

# 404 — unknown GUID
curl -s "$BASE_URL/api/v1/reference-data/vessels/00000000-0000-4000-8000-00000000ffff" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# 404 — unknown route
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/not-a-route"

# 400 — invalid administration
curl -s "$BASE_URL/api/v1/reference-data/vessels?administration=Jersey" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# 400 — unknown query parameter
curl -s "$BASE_URL/api/v1/reference-data/vessels?notAParam=1" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# 400 — unsupported view (gears; vessels ignore `view`)
curl -s "$BASE_URL/api/v1/reference-data/gears?view=bogus" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# 400 — unsupported dataset path value on the write route (error.code is
# "invalid_request", not "invalid_dataset" — see docs/api-reference.md)
curl -s -X PUT "$BASE_URL/api/v1/reference-data/not-a-dataset" \
  -H "Authorization: Bearer $WRITE_TOKEN" \
  -F "file=@/tmp/ports-upload.json;type=application/json" | jq

# 400 — map/ports only recognises `bbox`; any other query parameter is unsupported
curl -s "$BASE_URL/api/v1/reference-data/map/ports?code=GBPLY" \
  -H "Authorization: Bearer $READ_TOKEN" | jq

# 400 — map/statistical-areas no longer accepts `bbox`/`code`/`parentCode` (see §10)
curl -s "$BASE_URL/api/v1/reference-data/map/statistical-areas?bbox=-6,49,-3,51" \
  -H "Authorization: Bearer $READ_TOKEN" | jq
```

## 14a. Staff (workforce) tenant checks

Needs the `ENTRA_STAFF_*` exports from [§2](#2-start-a-local-authentication-stub-required-for-authenticated-routes).
The Admin UI calls with a workforce-tenant token; staff are authorised by the same User Profile
Service roles as users, and the caller kind is set from the validating tenant, never from a claim.

```bash
# 200 — staff token, role admin--Observer grants reference-data.read
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels" \
  -H "Authorization: Bearer $STAFF_READ_TOKEN"

# 200 — staff with the Exporter role can export; 403 — staff without it cannot
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels?format=csv" \
  -H "Authorization: Bearer $STAFF_EXPORT_TOKEN"
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels?format=csv" \
  -H "Authorization: Bearer $STAFF_READ_TOKEN"

# 403 — a valid staff token for a principal with no roles
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels" \
  -H "Authorization: Bearer $STAFF_NO_ROLES_TOKEN"

# 401 — right tenant, wrong audience
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels" \
  -H "Authorization: Bearer $STAFF_WRONG_AUDIENCE_TOKEN"

# 401 — issuer is not a trusted tenant
curl -s -o /dev/null -w "%{http_code}\n" "$BASE_URL/api/v1/reference-data/vessels" \
  -H "Authorization: Bearer $UNKNOWN_ISSUER_TOKEN"
```

Startup checks (each command must fail immediately with the message shown):

```bash
# Partial staff set (only the issuer) — fails startup
ENTRA_STAFF_ISSUER=https://staff.example.com/t/v2.0 node -e "import('./src/config.js')" 2>&1 | grep -m1 "Error:"
# -> Staff Entra configuration is partial: ENTRA_STAFF_ISSUER, ENTRA_STAFF_AUDIENCE and ENTRA_STAFF_OIDC_METADATA_URL must all be set, or all be unset.

# Staff issuer equal to the user issuer — fails startup
ENTRA_USER_ISSUER=https://x.example.com/t/v2.0 ENTRA_STAFF_ISSUER=https://x.example.com/t/v2.0 \
  ENTRA_STAFF_AUDIENCE=a ENTRA_STAFF_OIDC_METADATA_URL=http://localhost:1/x \
  node -e "import('./src/config.js')" 2>&1 | grep -m1 "Error:"
# -> ENTRA_STAFF_ISSUER must differ from ENTRA_USER_ISSUER: each caller kind requires its own issuer.
```

To confirm staff access is disabled when unconfigured, restart the app **without** the three
`ENTRA_STAFF_*` exports: `$STAFF_READ_TOKEN` then returns `401`.

## 15. Shut everything down

```bash
# Stop the app with Ctrl+C in its terminal, and the stub servers with Ctrl+C in theirs, then:
npm run floci:down

# Or, to also wipe persisted Floci state:
npm run floci:reset
```
