# Reference Data Service — API Reference

This is the authoritative narrative API contract for the Reference Data Service, generated from
the implemented routes, controllers, and query configurations under [`src/routes`](../src/routes)
and [`src/reference-data`](../src/reference-data). It documents behaviour as implemented, not as
originally planned — see [Known limitations and deferred work](../README.md#known-limitations-and-deferred-work)
for gaps. A machine-readable [OpenAPI 3.1 contract](../src/openapi/openapi.yaml) is also published
(see [README § OpenAPI specification](../README.md#openapi-specification)) and is also served live
by this service at [`GET /openapi.json`](#openapi-document-endpoints) and `GET /openapi.yaml`;
where the two ever disagree, the implementation — and the OpenAPI contract, verified by automated
drift detection — is authoritative.

> **Corrections (found while authoring the OpenAPI contract, see
> [Step 33](../design/github-prompts/Step-33-Reference-Data-Service-OpenAPI.md)):**
>
> 1. This document previously stated that `PUT /api/v1/reference-data/{dataset}` with an
>    unsupported `{dataset}` value (e.g. `map-ports`) returns `400` with
>    `error.code = "invalid_dataset"`. The implemented route validates `{dataset}` with Hapi/Joi
>    route validation, which returns `error.code = "invalid_request"` instead — confirmed by
>    [`src/routes/upload-validation.test.js`](../src/routes/upload-validation.test.js).
> 2. This document previously stated that [Map ports (derived)](#map-ports-derived) supports
>    `code`, `countryCode`, and `query` "with the same semantics as the Ports JSON API". The
>    implementation ([`map-ports-query-service.js`](../src/reference-data/query/map-ports-query-service.js))
>    recognises only `bbox`; any other query parameter returns `400 invalid_request` — confirmed by
>    [`map-ports-query-service.test.js`](../src/reference-data/query/map-ports-query-service.test.js)
>    (`'rejects an unsupported query parameter'`).
>
> All affected mentions below have been corrected to match the implementation.

All routes are prefixed `/api/v1/reference-data` unless otherwise noted. All examples use
fictional, deterministic GUIDs (`00000000-0000-4000-8000-...`, the same convention used by the
committed local seed data) — never real data or credentials.

- [Authentication and permissions](#authentication-and-permissions)
- [Standard error envelope](#standard-error-envelope)
- [Conditional requests and caching](#conditional-requests-and-caching)
- [OpenAPI document endpoints](#openapi-document-endpoints)
- [Manifest](#manifest)
- [Canonical and mobile views](#canonical-and-mobile-views)
- [Vessels](#vessels)
- [Gears](#gears)
- [Ports](#ports)
- [Species](#species)
- [Map land](#map-land)
- [Map statistical areas](#map-statistical-areas)
- [Map ports (derived)](#map-ports-derived)
- [Validation-only upload](#validation-only-upload)
- [Atomic collection replacement](#atomic-collection-replacement)

## Authentication and permissions

Every route below except the three health/operational endpoints (`/health`, `/health/ready`,
`/health/dependencies`) and the two [OpenAPI document endpoints](#openapi-document-endpoints)
(`/openapi.json`, `/openapi.yaml`) requires a `Bearer` token validated by the Authentication
Service integration (see [README § Security](../README.md#security)). Authentication fails
**closed**.

| Route                                                                                | Permission              |
| ------------------------------------------------------------------------------------ | ----------------------- |
| `GET /health`, `/health/ready`, `/health/dependencies`                               | None (unauthenticated)  |
| `GET /openapi.json`, `/openapi.yaml`                                                 | None (unauthenticated)  |
| `GET /api/v1/reference-data/manifest`                                                | `reference-data.read`   |
| `GET .../vessels`, `.../gears`, `.../ports`, `.../species` (collection + item)       | `reference-data.read`   |
| `GET .../map/land`, `.../map/statistical-areas` (collection + item), `.../map/ports` | `reference-data.read`   |
| `GET .../vessels?format=csv` (CSV export)                                            | `reference-data.export` |
| `PUT .../{dataset}` (validation-only or full replacement)                            | `reference-data.upload` |

A missing/invalid/expired token returns `401 unauthorized`; a valid token lacking the required
permission returns `403 forbidden`; an unavailable Authentication Service returns
`503 authentication_service_unavailable`.

Permissions are derived from the caller's User Profile Service roles, which have the form
`{vesselId}--{roleName}` (e.g. `PH1234--Skipper`). The vessel part is ignored; the `roleName` is
looked up in the role definitions and must grant the required capability. Entries that are not
exactly two non-empty parts separated by `--` grant nothing.

```text
Authorization: Bearer <token>
```

## Standard error envelope

Every error response (except a bodyless `304`) uses:

```json
{
  "error": {
    "code": "invalid_request",
    "message": "The request contains validation errors.",
    "traceId": "5b1e6e2a-6e77-4c1a-9b3a-2e6f9a7d9c11",
    "dataset": "vessels",
    "retryable": false,
    "details": [
      { "path": "limit", "message": "\"limit\" must be a positive number" }
    ]
  }
}
```

`dataset`, `retryable`, and `details` are omitted when not applicable. `traceId` echoes the
request's `x-cdp-request-id` correlation header. Stack traces, raw Joi/Boom internals, and raw AWS
SDK errors are never included (see [README § Security](../README.md#security)).

### Status code catalogue

| Status                       | Example `error.code`                                                                              | Meaning                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `400 Bad Request`            | `invalid_request`, `invalid_dataset`, `invalid_json`                                              | Malformed query/path/body input                                                                |
| `401 Unauthorized`           | `unauthorized`                                                                                    | Missing, invalid, or expired token                                                             |
| `403 Forbidden`              | `forbidden`                                                                                       | Authenticated but missing the required permission                                              |
| `404 Not Found`              | `reference_item_not_found`, `map_layer_not_found`, `route_not_found`                              | Unknown GUID or route                                                                          |
| `409 Conflict`               | `collection_version_exists`, `collection_modified`                                                | Duplicate version, or a stale `If-Match` / manifest race (this repository never returns `412`) |
| `413 Content Too Large`      | `payload_too_large`                                                                               | Upload exceeds `REFERENCE_DATA_MAX_UPLOAD_BYTES`                                               |
| `415 Unsupported Media Type` | `unsupported_media_type`                                                                          | Wrong file content type for the dataset's format                                               |
| `422 Unprocessable Entity`   | `schema_validation_failed`, `business_validation_failed`                                          | Structural or business validation failed                                                       |
| `500 Internal Server Error`  | `internal_error`                                                                                  | Unexpected failure (never exposes cause detail)                                                |
| `503 Service Unavailable`    | `authentication_service_unavailable`, `reference_store_unavailable`, `reference_data_unavailable` | A dependency is unavailable, or startup hydration has not yet produced valid active data       |

Example `404`:

```json
{
  "error": {
    "code": "reference_item_not_found",
    "message": "No vessels item was found for the supplied id.",
    "traceId": "5b1e6e2a-6e77-4c1a-9b3a-2e6f9a7d9c11",
    "dataset": "vessels",
    "retryable": false
  }
}
```

## Conditional requests and caching

Every read endpoint returns an `ETag` header and honours `If-None-Match`: a matching value
returns a bodyless `304 Not Modified` (still carrying `ETag` and `Cache-Control`). Read responses
use `Cache-Control: public, max-age=3600, stale-while-revalidate=86400`; administrative and error
responses use `Cache-Control: no-store`.

- The **manifest** ETag is derived only from the active `manifestId` + `version` — stable across
  every filtered (`?include=`) view.
- Each **collection/item** ETag is deterministic per `{collectionId, version}` (map/JSON alike) and,
  for JSON collection reads, also reflects the request's query parameters (so two different
  filtered views of the same active collection have different ETags).
- **`If-Match`** on the replacement `PUT` route is checked against the _active manifest entry's_
  deterministic `{collectionId, version}` ETag — **not** the per-request collection-read ETag.
  Compute it from a fresh `GET /manifest` response, not from a `GET` collection response.

## OpenAPI document endpoints

```http
GET /openapi.json
GET /openapi.yaml
```

Serves this service's own [OpenAPI 3.1 contract](../src/openapi/openapi.yaml) — the exact,
version-controlled file validated by `npm run openapi:validate` and checked for route/operation
drift by the automated test suite (see [README § OpenAPI specification](../README.md#openapi-specification))
— as parsed JSON (`/openapi.json`) or raw YAML text (`/openapi.yaml`). Read once at process
startup; the file never changes at runtime, so there is no per-request parsing cost and no
`ETag`/`If-None-Match` support.

- **Unauthenticated**, like `/health`, `/health/ready`, and `/health/dependencies` — this publishes
  API documentation, not reference data, so no `Bearer` token or permission is required.
- Returns `Cache-Control: public, max-age=3600, stale-while-revalidate=86400` (the same policy as
  every other read endpoint).
- `/openapi.json` responds with `Content-Type: application/json`; `/openapi.yaml` responds with
  `Content-Type: application/yaml`.

## Manifest

```http
GET /api/v1/reference-data/manifest
GET /api/v1/reference-data/manifest?include=vessels,ports
```

Returns the active version, GUID, ETag, format, and public URL of every persisted dataset
(`vessels`, `gears`, `ports`, `species`, `map-land`, `map-statistical-areas`). `map-ports` is never
included (always derived, never independently persisted).

- `include` — optional, comma-separated, case-sensitive canonical dataset identifiers. An
  unsupported or empty value returns `400 invalid_request`.
- Returns `503 reference_data_unavailable` if startup hydration has not yet produced a valid active
  manifest.

Example response:

```json
{
  "manifestId": "00000000-0000-4000-8000-000000000001",
  "version": "2026-01-01T00:00:00Z",
  "datasets": [
    {
      "dataset": "vessels",
      "collectionId": "00000000-0000-4000-8000-000000000010",
      "version": "local-seed-1",
      "schemaVersion": "1.0",
      "format": "json",
      "itemCount": 3,
      "lastModified": "2026-01-01T00:00:00Z",
      "url": "/api/v1/reference-data/vessels"
    }
  ]
}
```

## Canonical and mobile views

Gears, ports and species collection/item routes accept `?view=canonical` (default) or
`?view=mobile`. **Vessels are the exception**: they have a single enriched representation (see
[Vessels](#vessels)); `view` is still accepted on vessel routes with any value but is ignored and
only echoed in the collection body's `view` field.

- **`canonical`** returns the complete, authoritative record (every legacy-aligned field, full
  GUID and business-identifier set).
- **`mobile`** returns a smaller projection generated from canonical data for the Catch Recording
  mobile app. GUIDs (`id`) and the dataset's primary business code are always preserved; internal-
  only fields (denormalised search text, lookup-index scaffolding) are always stripped. Mobile
  projections are never separately persisted — they are computed per request from the active
  canonical collection.
- An unsupported `view` value on gears, ports or species returns `400 invalid_request`.

| Dataset   | Mobile fields                                                                                                                                                                                                                                  |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gears`   | `id`, `code`, `name`, `category { id, code, name }`, `pairFishing`, `requiredMeasurementIds`, `variableMeasurementIds`, plus a collection-level `measurements` array and (when `vesselLengthMetres` was supplied) a `context.vesselLengthBand` |
| `ports`   | `id`, `code`, `name`, `displayName`, `coordinate`                                                                                                                                                                                              |
| `species` | `id`, `faoCode`, `scientificName`, `displayName` (resolved per [Species](#species) below)                                                                                                                                                      |

## Vessels

```http
GET /api/v1/reference-data/vessels
GET /api/v1/reference-data/vessels/{id}
```

| Query parameter                                            | Behaviour                                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`                                                    | Free-text search across name, `namePln`, and every business identifier (case-insensitive contains; punctuation and whitespace are not ignored)                                                                                               |
| `name`                                                     | Case-insensitive contains match on `name`                                                                                                                                                                                                    |
| `pln`                                                      | Case-insensitive exact match on the resolved PLN (`externalMark`, else `registrationNumber`)                                                                                                                                                 |
| `adminPort`                                                | Case-insensitive contains match on the admin port **name or code**                                                                                                                                                                           |
| `administration`                                           | Repeatable (`?administration=Wales&administration=Scotland`); OR within the parameter. One of `England`, `Wales`, `Scotland`, `Northern Ireland`, `Isle of Man` (exact case)                                                                 |
| `status`                                                   | Repeatable `active` \| `inactive`; OR within the parameter. `active` is `status === "active"`, `inactive` is any other status. Overrides the default exclusion of inactive vessels                                                           |
| `cfr`, `uvi`, `ircs`, `externalMark`, `registrationNumber` | Exact match, case-insensitive                                                                                                                                                                                                                |
| `mmsi`                                                     | Exact match, case-sensitive                                                                                                                                                                                                                  |
| `ids`                                                      | Comma-separated list of GUIDs (max 50), deduplicated. The response also carries `unresolvedIds`                                                                                                                                              |
| `includeInactive`                                          | `true`/`false` (default `false`); "active" means `status === "active"`. Ignored when `status` is supplied                                                                                                                                    |
| `sort`                                                     | One of `name` (default), `namePln`, `cfr`, `externalMark`, `registrationNumber`, `lengthOverallMetres`, `pln`, `administration`, `adminPort` (by resolved port name), `status`; prefix with `-` for descending. Ties break on `id` ascending |
| `offset`, `limit`                                          | Pagination (default limit 50, max 500). `total` is the number of matches before pagination                                                                                                                                                   |
| `view`                                                     | Accepted and **ignored** (any value, never `400`)                                                                                                                                                                                            |

Different parameters combine with AND; repeated values of one parameter combine with OR. Text
filter values (`query`, `name`, `pln`, `adminPort`) are trimmed, must be non-empty and are limited
to 200 characters; there is no regular-expression input. A request with no parameter other than
`view` still returns the whole collection unpaginated (no `offset`/`limit` in the response), so
clients should always send `limit`. An invalid value returns `400 invalid_request` with a message
naming the parameter (for example `administration contains unsupported value(s); ...`).

`unresolvedIds` (present only when `ids` is supplied) lists, in request order, the valid-format
ids that are not in the vessels dataset at all; unknown ids never fail the request. A vessel that
exists but is inactive (and so is excluded by default) is **not** reported as unresolved.

```http
GET /api/v1/reference-data/vessels?administration=Wales&administration=Scotland&status=active&sort=-pln&limit=10
GET /api/v1/reference-data/vessels?ids=<guid>,<guid>
```

Unknown query parameters return `400 invalid_request`. Unknown `{id}` returns
`404 reference_item_not_found`.

### Vessel CSV export

```http
GET /api/v1/reference-data/vessels?format=csv
```

Requires `reference-data.export`; `reference-data.read` alone (or `reference-data.upload`) returns
`403 forbidden` with no data. `format` accepts exactly `csv` (a repeated value or any other value
returns `400 invalid_request` naming `format`). The export reuses every vessel filter and sort
above, so it contains the same vessels the admin table shows for the same query, but it ignores
`offset` and `limit` and always contains **every** match (an empty result is the header row only).
A request without `format` is the ordinary JSON query.

| Column           | Source                                                   |
| ---------------- | -------------------------------------------------------- |
| `Vessel`         | `name`                                                   |
| `PLN`            | resolved PLN                                             |
| `RSS`            | `identifiers.registrationNumber`                         |
| `Administration` | `administration`                                         |
| `Admin port`     | resolved admin port name (empty when unresolved)         |
| `Port code`      | admin port code                                          |
| `CFR number`     | `identifiers.cfr`                                        |
| `Status`         | `Active` for `status === "active"`, otherwise `Inactive` |

The response is `200 text/csv; charset=utf-8` with `Content-Disposition: attachment;
filename="vessels-<YYYY-MM-DD>.csv"` (UTC date) and `Cache-Control: no-store`. It carries no
`ETag` and `If-None-Match` is not honoured. Lines end in CRLF, cells containing a comma, quote or
line break are quoted per RFC 4180, and any cell starting with `=`, `+`, `-`, `@`, tab or carriage
return is prefixed with `'` so spreadsheet software never evaluates it as a formula. Rows are
streamed with backpressure, so the download starts immediately and the CSV is never built as one
in-memory string (the service's active vessel collection is itself held in memory, as for every
read).

A completed export is audited (`reference-data.vessels-export`) with the actor id, the row count and
the names of the filters used (plus the `administration`, `status` and `sort` values); filter text,
identifiers and file content are never audited or logged. Denied, invalid, failed or aborted
requests are not audited as exports.

### Vessel response representation

`GET /vessels` and `GET /vessels/{id}` return one representation for every `view` value: all
stored fields (including `administration` and `adminPort`) plus fields derived at response time
and never persisted:

| Derived field    | Rule                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `pln`            | `identifiers.externalMark`, else `identifiers.registrationNumber`, else `null`                  |
| `cfr`            | `identifiers.cfr`, else `null`                                                                  |
| `displayName`    | `namePln` when non-blank, else `name` + ` ` + `pln`, else `name`                                |
| `adminPort.name` | Name of the port with that `code` in the active `ports` dataset; `null` if it is not resolvable |

`adminPort` is `null` when the vessel has none.

**Consumer impact (merged representation).** Every vessel read (collection and item) now returns
this one representation: the former canonical fields plus `pln`, `cfr`, `displayName` and
`adminPort { code, name }`. Existing canonical fields are unchanged, so consumers that ignore
unknown fields keep working. A consumer that sent `?view=mobile` for vessels used to receive the
small mobile projection and now receives the full record; `view` is accepted and ignored (never
`400`), and `VesselMobileItem` is removed from the OpenAPI document. ETags change for vessel
responses on first read after deployment. Gears, ports and species keep their canonical/mobile
views.

The previous vessel `mobile` projection no longer
exists: `?view=mobile` now returns this full record (the mobile view was not in use). ETags keep
their existing mechanism (deterministic per collection revision and parsed request).

```json
// GET /api/v1/reference-data/vessels/73168db4-1996-46f8-91cb-2288fe2e689c
{
  "id": "73168db4-1996-46f8-91cb-2288fe2e689c",
  "name": "ACHILLES",
  "namePln": "ACHILLES PH1234",
  "identifiers": {
    "cfr": "GBR000A1234",
    "uvi": null,
    "mmsi": "232001234",
    "ircs": "MABC7",
    "externalMark": "PH1234",
    "registrationNumber": "PH1234"
  },
  "administration": "England",
  "adminPort": { "code": "GBPLY", "name": "Plymouth" },
  "typeCode": "FISHING",
  "registrationCountryCode": "GBR",
  "lengthOverallMetres": 8.74,
  "status": "active",
  "activeFrom": "2015-03-17",
  "activeTo": null,
  "pln": "PH1234",
  "cfr": "GBR000A1234",
  "displayName": "ACHILLES PH1234"
}
```

### Vessel administration and admin port (schema 1.0, additive)

Every published vessel record carries:

| Field            | Type                       | Rule                                                                                                                                        |
| ---------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `administration` | string, **required**       | Exactly one of `England`, `Wales`, `Scotland`, `Northern Ireland`, `Isle of Man` (anything else is rejected with `invalid_enum_value`)      |
| `adminPort`      | object or `null`, optional | `{ "code": "<ports code>" }` — a reference only. The port name is never stored; it is resolved from the active `ports` dataset at read time |

`adminPort.code` is validated on upload against **every** port in the active `ports` dataset
(inactive ports still resolve). An unknown code is rejected with
`422 business_validation_failed` and the issue code `unknown_port_code` at
`items[n].adminPort.code`. No vessel-specific RSS field is added: the RSS number is
`identifiers.registrationNumber` (assumption A-01, pending data-owner confirmation).

> **Publication order: ports before vessels.** A vessels upload that references any `adminPort`
> needs the `ports` dataset to be loaded. If it is not, the request fails with a retryable
> `503 reference_data_unavailable`, nothing is persisted and the previously active vessels
> collection stays active. Publish (or hydrate) `ports` first, then `vessels`. The local bootstrap
> already does this. A vessels collection with no `adminPort` values does not need ports.

## Gears

```http
GET /api/v1/reference-data/gears
GET /api/v1/reference-data/gears/{id}
```

| Query parameter                                                                                                              | Behaviour                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`                                                                                                                      | Free-text search across name, code, type, category name/code, and characteristic names/codes                                                                                                                                                                                           |
| `code`, `categoryCode`                                                                                                       | Exact match, case-insensitive                                                                                                                                                                                                                                                          |
| `categoryId`                                                                                                                 | Exact match, case-sensitive (GUID)                                                                                                                                                                                                                                                     |
| `pairFishing`                                                                                                                | `true`/`false`                                                                                                                                                                                                                                                                         |
| `vesselLengthMetres`                                                                                                         | A positive number giving mobile-view vessel-length context (bands: `under-10m` `<10`, `10-to-12m` `>=10 and <=12`, `over-12m` `>12`). Narrows which characteristics appear in the mobile `measurements`/`context.vesselLengthBand` output; it never removes a gear from the result set |
| `includeInactive`, `sort` (`name`, `code`, `type`, `categoryName`, `categoryCode`, `pairFishing`), `offset`, `limit`, `view` | As above                                                                                                                                                                                                                                                                               |

The canonical `fixed` characteristic field is preserved as-is; the mobile view's `required` vs
`variable` measurement-id split follows the documented mapping: `fixed && required` →
`requiredMeasurementIds`; anything else (including `fixed && !required`) → `variableMeasurementIds`.

Canonical `GearItem`/`GearApplicableCharacteristic` entries also embed resolved reference details
directly, so a single standard request carries everything previously only available by also calling
the mobile view: each item gets a `category { id, code, name }` object alongside the existing
`categoryId`, and each `applicableCharacteristics[]` entry gets a `measurement { id, code, name, unit,
dataType, minValue, maxValue }` object alongside the existing `characteristicId`. `fixed`, `required`
and `vesselLengthApplicability` are unchanged. This is additive only — no existing field is renamed or
removed, and the mobile view's own response shape is unaffected.

Example — canonical gear item (abridged):

```json
// GET /api/v1/reference-data/gears/00000000-0000-4000-8000-000000000025
{
  "id": "00000000-0000-4000-8000-000000000025",
  "code": "OTB",
  "name": "Otter trawl",
  "type": "trawl",
  "categoryId": "00000000-0000-4000-8000-000000000021",
  "category": {
    "id": "00000000-0000-4000-8000-000000000021",
    "code": "TOWED",
    "name": "Towed gear"
  },
  "pairFishing": false,
  "applicableCharacteristics": [
    {
      "id": "00000000-0000-4000-8000-000000000041",
      "characteristicId": "00000000-0000-4000-8000-000000000051",
      "measurement": {
        "id": "00000000-0000-4000-8000-000000000051",
        "code": "MESH_SIZE",
        "name": "Mesh size",
        "unit": "mm",
        "dataType": "number",
        "minValue": 20,
        "maxValue": 300
      },
      "fixed": true,
      "required": false,
      "vesselLengthApplicability": ["under-10m", "10-to-12m"]
    }
  ],
  "active": true
}
```

## Ports

```http
GET /api/v1/reference-data/ports
GET /api/v1/reference-data/ports/{id}
```

| Query parameter                                                                      | Behaviour                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`                                                                              | Free-text search across name, code, country code                                                                                                                                             |
| `code`                                                                               | Exact match, **case-sensitive** (leading zeros/case never normalised)                                                                                                                        |
| `countryCode`                                                                        | Exact match, case-insensitive                                                                                                                                                                |
| `latitude`, `longitude`, `radiusKm`                                                  | Radius search — **all three or none**; `radiusKm` must be `>0` and `<=1000`; distance uses the Haversine great-circle formula, boundary is inclusive; ports with no `coordinate` never match |
| `includeInactive`, `sort` (`name`, `code`, `countryCode`), `offset`, `limit`, `view` | As above                                                                                                                                                                                     |

## Species

```http
GET /api/v1/reference-data/species
GET /api/v1/reference-data/species/{id}
```

| Query parameter                                                                    | Behaviour                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`                                                                            | Free-text search across FAO code, scientific name, all common names, all local names                                                                                                      |
| `faoCode`, `scientificName`                                                        | Exact match, case-insensitive                                                                                                                                                             |
| `countryCode`                                                                      | Exact match, case-insensitive; matches if **any** `commonNames[].countryCode` matches. Also supplies the "requested country" context used by mobile name resolution (below)               |
| `languageCode`                                                                     | Exact match, case-insensitive, **full tag only** (`en` does not match `en-GB`); matches if any `localNames[].languageCode` matches                                                        |
| `Accept-Language` header                                                           | First tag only (before any `;q=`), case-insensitive; supplies the "requested language" context for mobile name resolution. Absent header ⇒ no language context (never implicitly `en-GB`) |
| `includeInactive`, `sort` (`faoCode`, `scientificName`), `offset`, `limit`, `view` | As above                                                                                                                                                                                  |

Mobile `displayName` resolution order (first match wins):

1. Official local name matching the requested language (`Accept-Language`).
2. Common name matching the requested country (`countryCode`).
3. Official `en-GB` local name.
4. First available country common name.
5. Scientific name.
6. FAO code.

## Map land

```http
GET /api/v1/reference-data/map/land
```

Returns a GeoJSON `FeatureCollection` (`application/geo+json`, WGS84, longitude-first). No item
route exists (collection-only). No pagination (`offset`/`limit` are not accepted).

| Query parameter | Behaviour                                                                                                                                                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`         | Free-text search on feature `name` only (the only text property this dataset's schema defines)                                                                                                                                           |
| `bbox`          | `minLongitude,minLatitude,maxLongitude,maxLatitude`; true polygon/multi-polygon geometric intersection (not just an envelope check); antimeridian-crossing boxes (`minLongitude > maxLongitude`) are rejected with `400 invalid_request` |

## Map statistical areas

> ⚠️ **Breaking change (this dataset only).** This endpoint now serves the **raw upstream ArcGIS
> export, unchanged** — see
> [ADR 0001](./adr/0001-map-statistical-areas-raw-epsg3857-contract.md) and
> [Known limitations and deferred work](../README.md#known-limitations-and-deferred-work) in the
> README. It is **not** RFC 7946-conformant (non-WGS84 CRS + a `crs` member + id-less features). No
> other dataset's contract is affected, and the route stays at `/api/v1` (no `/api/v2`).

```http
GET /api/v1/reference-data/map/statistical-areas
GET /api/v1/reference-data/map/statistical-areas/{id}
```

Returns the raw ArcGIS/shapefile export `FeatureCollection`/`Feature` (`application/geo+json`),
**unchanged** — field names, coordinates, and the top-level GeoJSON `crs` member are served
byte-for-field as sourced. No pagination.

- **Geometry/CRS**: `MultiPolygon`, **EPSG:3857 (Web Mercator, metres)** — **not** WGS84 degrees.
  The collection response's `metadata.crs` is `"EPSG:3857"`, and the stored collection's raw
  top-level GeoJSON `crs` member (`{ "type": "name", "properties": { "name":
"urn:ogc:def:crs:EPSG::3857" } }`) is passed through unchanged at the top level of the collection
  response.
- **Feature shape**: raw ArcGIS properties — `OBJECTID`, `OBJECTID_1`, `ICESNAME`, `SOUTH`, `WEST`,
  `NORTH`, `EAST`, `AREA_KM2`, `stat_x`, `stat_y`, `sub_code`, `sub_str`, `sub_x`, `sub_y`,
  `Shape_Leng`, `Shape_Area`. There is **no `Feature.id`**.
- **`{id}` lookup**: the integer **`OBJECTID`** (not a GUID, not `code`). A non-integer `{id}`
  returns `400 invalid_request`; an unknown `OBJECTID` returns `404`.

| Query parameter        | Behaviour                                                                                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`                | Free-text search across `ICESNAME` and `sub_code`                                                                                                                |
| `sub_code`, `ICESNAME` | Exact match, case-insensitive. `sub_code` is the business-uniqueness key; `ICESNAME` legitimately repeats across subrectangles of the same parent ICES rectangle |

**Removed for this dataset** (compared with the previously documented contract): `bbox`, `code`,
`parentCode` — all now return `400 invalid_request` (unrecognised query parameter). A WGS84-degree
`bbox` cannot be applied to this dataset's EPSG:3857 metre coordinates without reprojection, which
this dataset deliberately does not perform (see ADR 0001). `code`/`parentCode` have no analogue in
the raw ArcGIS shape.

## Map ports (derived)

```http
GET /api/v1/reference-data/map/ports
```

A derived GeoJSON `FeatureCollection` computed from the **active `ports` collection** — never
independently uploaded, persisted, or given its own manifest entry. Ports without a `coordinate`
are excluded from this layer but remain present in the canonical `ports` JSON collection.

| Query parameter | Behaviour                                              |
| --------------- | ------------------------------------------------------ |
| `bbox`          | Point-in-bounding-box check (ports are point geometry) |

`code`, `countryCode`, and `query` are **not** supported on this derived route (unlike the
[Ports](#ports) JSON API) and return `400 invalid_request` ("Unsupported query parameter(s)") —
confirmed by [`map-ports-query-service.test.js`](../src/reference-data/query/map-ports-query-service.test.js)
(`'rejects an unsupported query parameter'`). Filter on the canonical [Ports](#ports) collection
instead if you need to narrow by those fields before consuming `map/ports`.

## Validation-only upload

```http
PUT /api/v1/reference-data/{dataset}?validateOnly=true
Content-Type: multipart/form-data
Authorization: Bearer <token with reference-data.upload>
```

- `{dataset}` — one of `vessels`, `gears`, `ports`, `species`, `map-land`,
  `map-statistical-areas`. `map-ports` is rejected (`400 invalid_request`) — it can never be
  uploaded.
- Multipart body: one `file` part (`application/json` or `application/geo+json` matching the
  dataset's format — a mismatch returns `415 unsupported_media_type`), plus optional text fields
  `schemaVersion`, `version`, `effectiveFrom`, `description` (cross-checked against the collection
  envelope; a mismatch returns `400 invalid_request`).
- Bounded by `REFERENCE_DATA_MAX_UPLOAD_BYTES` (25 MiB default) — exceeding it returns
  `413 payload_too_large` before the body is parsed.
- For `vessels`, `adminPort.code` values are checked against the active `ports` dataset (see
  [Vessel administration and admin port](#vessel-administration-and-admin-port-schema-10-additive));
  if `ports` is not loaded the request fails with a retryable `503 reference_data_unavailable`.
- Runs the full structural → canonical normalisation → business validation pipeline and returns
  counts, `changed`, and `warnings` — **never persists, never updates the manifest, never replaces
  the in-memory active collection**.

Valid example response (`200`):

```json
{
  "dataset": "ports",
  "valid": true,
  "schemaVersion": "1.0",
  "version": "2026-02-01",
  "receivedItemCount": 42,
  "normalisedItemCount": 42,
  "changed": true,
  "warnings": []
}
```

Invalid example response (`422 business_validation_failed`):

```json
{
  "error": {
    "code": "business_validation_failed",
    "message": "The uploaded ports collection contains validation errors.",
    "traceId": "5b1e6e2a-6e77-4c1a-9b3a-2e6f9a7d9c11",
    "dataset": "ports",
    "retryable": false,
    "details": [
      {
        "code": "duplicate_business_code",
        "message": "Duplicate port code: GB007",
        "path": "items[3].code",
        "itemIndex": 3
      }
    ]
  }
}
```

## Atomic collection replacement

```http
PUT /api/v1/reference-data/{dataset}
Content-Type: multipart/form-data
Authorization: Bearer <token with reference-data.upload>
If-Match: "<active manifest entry etag>"   (optional)
```

Runs the same validation/normalisation pipeline as the validation-only mode, then:

1. Writes a new, **immutable** versioned collection object (re-using the same `version` twice with
   different content is always rejected — `409 collection_version_exists`).
2. Conditionally activates the manifest (optimistic concurrency on the manifest's own ETag,
   independent of any client-supplied `If-Match`).
3. Atomically publishes the new collection into the in-memory active store.
4. Returns the new (and, on replacement, previous) collection metadata.

**Idempotency**: uploading the same `version` with the same content again succeeds with
`idempotent: true` and performs no new writes (if this instance's in-memory store does not yet
hold that dataset, it is populated from the identical content). The same `version` with _different_ content returns
`409 collection_version_exists`. A supplied `If-Match` that does not match the active manifest
entry's `{collectionId, version}` ETag returns `409 collection_modified`. A failed replacement
(validation failure, conflict, or persistence error) never modifies the active collection or
manifest — the previous version remains fully active. `map-ports` cannot be uploaded
(`400 invalid_request`), being always derived from `ports`.

**Multi-instance note**: this service holds active data as process-local memory (see
[README § In-Memory Data Store](../README.md#in-memory-data-store)). A successful replacement is
published immediately in the replying instance; other running instances pick it up on their own
next [cache-refresh cycle](../README.md#cache-refresh-module) (`REFERENCE_DATA_REFRESH_INTERVAL_MS`,
default 60s), not instantly.

Successful example response (`200`):

```json
{
  "dataset": "ports",
  "collectionId": "00000000-0000-4000-8000-000000000030",
  "schemaVersion": "1.0",
  "version": "2026-02-01",
  "status": "active",
  "itemCount": 42,
  "etag": "\"a3f5...\"",
  "checksum": "sha256-...",
  "sizeBytes": 18432,
  "manifest": {
    "manifestId": "00000000-0000-4000-8000-000000000001",
    "version": "2026-02-01T00:00:00Z"
  },
  "warnings": [],
  "previousCollection": {
    "version": "local-seed-1",
    "collectionId": "00000000-0000-4000-8000-000000000030"
  }
}
```

Stale-precondition example response (`409`):

```json
{
  "error": {
    "code": "collection_modified",
    "message": "The active collection changed after the upload was prepared.",
    "traceId": "5b1e6e2a-6e77-4c1a-9b3a-2e6f9a7d9c11",
    "dataset": "ports",
    "retryable": false,
    "details": [{ "code": "etag_mismatch", "providedEtag": "\"stale-etag\"" }]
  }
}
```
