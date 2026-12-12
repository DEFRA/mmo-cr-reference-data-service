# Service Capability Description — MMO Catch Recording Reference Data Service

> Purpose: help architects, new developers and AI assistants decide when to route a request to this service.
> Source of truth: the implemented routes, query configurations, validators and persistence code (not plans).

## Service Summary

- **Service name:** `mmo-cr-reference-data-service` (Catch Recording Reference Data Service)
- **Business domain:** Marine Management Organisation (MMO) / DEFRA — Catch Recording (fisheries catch reporting).
- **Purpose:** It is the authoritative, read-optimised publisher of the shared lookup data that catch recording
  needs: fishing **vessels, fishing gears (with their measurable characteristics), ports, species**, and
  **map layers** (land, ICES statistical areas, ports as points). It serves that data to other Catch Recording
  services and to the mobile app, in a full ("canonical") shape or a slimmed-down ("mobile") shape, and lets
  authorised administrators validate and publish new versions of each dataset.
- **Why it exists:** Many services and the mobile client need the same trustworthy lists (e.g. "which vessel is
  this?", "which gear needs which measurements?"). Centralising them gives one versioned source of truth,
  consistent validation of the data, fast lookups, and a safe way to release updated datasets without redeploying
  consumers. Consumers can discover what changed through a version manifest.

## Primary Responsibilities

| Responsibility                        | Capability                                                                                                                                 | Why it belongs here                                                               | Example use                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Serve reference collections and items | Search, filter, sort, paginate and fetch single records for vessels, gears, ports, species                                                 | One owner of lookup data avoids copies drifting apart                             | Mobile app populates a vessel picker; a catch service resolves a species code |
| Provide mobile-optimised views        | Computed slim projections (e.g. species display name resolved by language/country; gear measurements by vessel length band)                | Presentation of reference data for the mobile app depends on reference-data rules | App requests `?view=mobile` for gears with the vessel's length                |
| Serve geographic layers               | GeoJSON for land, ICES statistical areas, and port points; bounding-box filtering                                                          | Spatial reference data is part of the same release lifecycle                      | Map screen loads land/ports in the visible area                               |
| Publish a dataset manifest            | Lists active version/ETag/URL of every dataset                                                                                             | Lets clients know when to refresh cached data                                     | Client checks the manifest and re-downloads only changed datasets             |
| Validate candidate datasets           | Dry-run (`validateOnly`) of structural, canonical-normalisation and business-rule validation (duplicate codes, relationships, date ranges) | Data quality rules are domain knowledge of reference data                         | An admin checks a new ports file before release                               |
| Publish new dataset versions          | Atomic full-collection replacement with immutable versions, idempotency and optimistic concurrency                                         | Guarantees consumers never see a half-published dataset                           | Admin releases new species list; rollback-safe on failure                     |
| Keep data fresh and resilient         | Persists to object storage, hydrates memory at startup, periodically refreshes from the active manifest                                    | Keeps multiple instances consistent and fast                                      | A second instance picks up a new version within ~60 s                         |
| Protect access                        | Requires a validated bearer token with `reference-data.read` / `reference-data.upload` / `reference-data.export` permissions               | Reference data writes must be restricted                                          | Only authorised admins may upload                                             |
| Operational visibility                | Health, readiness, dependency status, OpenAPI contract endpoints                                                                           | Platform probing and API discovery                                                | Platform readiness probe; developer fetches `/openapi.json`                   |

## Business Capabilities

| Capability                                          | Description                                                                                                                                   | Owned By This Service                                                  |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Reference Data (Vessels)                            | Registered fishing vessels with identifiers (CFR, UVI, IRCS, MMSI, external mark/PLN, registration number), name, length, status              | Yes                                                                    |
| Reference Data (Gears)                              | Gear types, categories, applicable measurable characteristics (units, ranges, required/fixed, vessel-length applicability), pair fishing flag | Yes                                                                    |
| Reference Data (Ports)                              | Landing/ports list with codes, country and coordinates                                                                                        | Yes                                                                    |
| Reference Data (Species)                            | Species by FAO code, scientific name, multilingual common/local names                                                                         | Yes                                                                    |
| Geospatial Reference Data                           | Land polygons, ICES statistical areas (raw EPSG:3857 export), derived port points                                                             | Yes                                                                    |
| Reference Data Versioning / Manifest                | Versioned, immutable dataset releases and active-version manifest                                                                             | Yes                                                                    |
| Reference Data Administration (upload & validate)   | Validation-only and publish operations per dataset                                                                                            | Yes (the publish/validate API; source files are supplied by operators) |
| Mobile Data Projection                              | Compact per-request views for the mobile app                                                                                                  | Yes                                                                    |
| Authorisation check on its own endpoints            | Enforces read/write permission using externally issued tokens and role data                                                                   | Enforcement only; identity and role assignment are external            |
| Authentication / identity provider                  | Issuing tokens, managing users                                                                                                                | No                                                                     |
| User profiles / roles management                    | Maintaining users and role assignments                                                                                                        | No                                                                     |
| Catch record / landing / declaration management     | Recording and submitting catches                                                                                                              | No                                                                     |
| Notifications, reporting, billing, document storage | —                                                                                                                                             | No                                                                     |

## What This Service Owns

Authoritative within this service (source of truth for the published lists):

- **Vessel** records (GUID `id`, name, identifiers, length, status active/inactive).
- **Gear** records, **gear categories** and **gear characteristics/measurements** (with units, min/max, data types).
- **Port** records (code, name, country, optional coordinate).
- **Species** records (FAO code, scientific name, common names by country, local names by language).
- **Map land** features, **map statistical areas** (ICES rectangles/subrectangles, keyed by `OBJECTID`).
- **Map ports** — derived view of ports with coordinates; never stored independently.
- **Dataset manifest**: manifest id/version, per-dataset collection id, version, schema version, item count, ETag, checksum.
- **Collection versions**: immutable historic versions of each dataset held in object storage.
- Domain rules for these datasets: canonical shape, normalisation, duplicate-code and relationship validation, vessel length bands (<10 m, 10–12 m, >12 m), species display-name resolution order.

Storage model: published collections live in object storage (S3); active data is also held in each instance's memory for
fast queries. There is no relational database and no per-user data.

## What This Service Does NOT Own

- **Does not authenticate users or issue tokens.** It validates Microsoft Entra External ID bearer tokens issued elsewhere.
- **Does not own users, roles or permissions.** It asks a User Profile / authorisation service for the caller's roles and role definitions.
- **Does not store catch records, landings, declarations, trips, certificates or their statuses.** It only supplies lookup data they reference by id/code.
- **Does not decide which vessel a user may report for** (user–vessel entitlement) — it only describes vessels.
- **Is not an upstream registry integration.** It does not pull from national vessel/species registers on its own; operators supply dataset files through the upload API (or local seed data in development).
- **Does not reproject or enrich geography.** Statistical areas are served as received (EPSG:3857, no `Feature.id`); no WGS84 bounding-box search there.
- **No notifications, reporting, billing, document storage, or search across non-reference domains.**
- **Does not support partial/record-level edits.** Updates are whole-collection replacements only; there are no create/update/delete endpoints for individual records.

## API Capability Mapping

Base path `/api/v1/reference-data`. All except health and OpenAPI endpoints require a bearer token.

| Endpoint / Operation                                   | Business Purpose                                                                                      | When To Use                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /manifest` (optional `include=`)                  | Discover active versions of every dataset                                                             | To decide whether cached reference data is stale                    |
| `GET /vessels`, `GET /vessels/{id}`                    | Find/fetch vessels by name or identifier; resolve many ids at once (up to 50)                         | Vessel selection, resolving a vessel id/PLN/CFR to details          |
| `GET /gears`, `GET /gears/{id}`                        | Find/fetch gears with required/variable measurements; filter by category, pair fishing, vessel length | Gear selection and knowing which measurements to capture            |
| `GET /ports`, `GET /ports/{id}`                        | Find/fetch ports by code, country or text                                                             | Port pick lists, resolving a port code                              |
| `GET /species`, `GET /species/{id}`                    | Find/fetch species by FAO code, scientific/common/local name, country, language                       | Species pick lists, localised display names                         |
| `GET /map/land`                                        | Land outline as GeoJSON, filterable by bounding box                                                   | Rendering the map base layer                                        |
| `GET /map/statistical-areas`, `/{OBJECTID}`            | ICES statistical areas as raw GeoJSON                                                                 | Locating catch areas on a map or resolving an area by code          |
| `GET /map/ports`                                       | Ports as map points, by bounding box                                                                  | Showing ports on a map                                              |
| `PUT /{dataset}?validateOnly=true`                     | Dry-run validation of a candidate dataset file                                                        | Before releasing data; checking file quality                        |
| `PUT /{dataset}` (optional `If-Match`)                 | Publish a new version of a dataset atomically                                                         | Releasing updated vessels/gears/ports/species/map data (admin only) |
| `GET /health`, `/health/ready`, `/health/dependencies` | Liveness, readiness (data loaded), dependency status                                                  | Platform probes and diagnostics                                     |
| `GET /openapi.json`, `/openapi.yaml`                   | Machine-readable API contract                                                                         | Client generation, API discovery                                    |

Common behaviours: `?view=canonical|mobile`, pagination (`offset`, `limit`), sorting, `includeInactive`, ETag/conditional requests,
standard JSON error envelope.

## Typical Usage Scenarios

**Scenario: A fisher opens the mobile app to start a catch record and picks their vessel.**

- This service: searches/returns vessels (single enriched representation), returns details by id.
- Not this service: authenticating the user, deciding which vessels the user is entitled to, storing the catch record.

**Scenario: The user selects gear and is asked for gear measurements.**

- This service: returns gears and, for the vessel's length, which measurements are required vs. variable.
- Not this service: storing the entered measurements or validating them against the catch.

**Scenario: The user records species caught.**

- This service: supplies species with display names resolved for the user's language/country; resolves a FAO code.
- Not this service: storing quantities, weights or catch areas.

**Scenario: The user chooses a landing port or a fishing area on a map.**

- This service: ports, land layer and statistical-area geometry.
- Not this service: recording the landing or validating the location against a catch.

**Scenario: The app starts and wants to refresh offline data.**

- This service: manifest shows which datasets changed; the app re-fetches only those.

**Scenario: An administrator releases a new species list.**

- This service: validates the file (dry run), then atomically publishes a new immutable version; rejects duplicates, bad relationships, version re-use with different content, or stale `If-Match`; keeps previous version active on failure.
- Not this service: preparing the source data, approving the release process, or managing the admin's role assignment.

**Scenario: Another backend service validates that a vessel/port/species id on a submission exists.**

- This service: item lookup by id or code.
- Not this service: the submission's own validation and persistence.

## Position Within The Platform

- **Callers (likely):** the Catch Recording mobile app (via its backend/gateway), other Catch Recording backend services (catch/landing/declaration and reporting services that need lookups), and administrative tooling or operators who publish data.
- **Depends on:**
  - Microsoft Entra External ID — to verify caller tokens.
  - A User Profile / authorisation service — to determine caller roles and role definitions (reads/writes are permitted only with the proper permission).
  - Object storage — durable home of published datasets (internal implementation detail).
- **Role:** a foundational, mostly read-only "lookup and release" service sitting beneath transactional catch-recording services. It holds no user transactions and is a leaf for data: it calls no other business service for domain data.

## Service Selection Guide

### Use This Service When

- Looking up, searching or listing vessels, gears, ports or species.
- Resolving a vessel PLN/CFR/MMSI/etc., port code, FAO species code or gear code to its record.
- Determining which measurements apply to a gear (optionally by vessel length band).
- Getting localised species display names.
- Retrieving map layers: land, ICES statistical areas, port points.
- Checking which version of reference data is current (manifest) or whether it changed.
- Validating or publishing a new version of a reference dataset.
- Retrieving the API's OpenAPI contract or health/readiness status.

### Do Not Use This Service When

- Authenticating users or issuing/refreshing tokens.
- Managing user profiles, roles or permission assignments.
- Creating, updating, submitting or querying catch records, landings, declarations or their statuses.
- Determining which vessels a user is authorised to report for.
- Editing a single vessel/port/species record (only whole-dataset replacement exists).
- Notifications, reporting/analytics, payments or document storage.
- Obtaining live data from external national registers (not integrated).
- Needing WGS84 bounding-box search over statistical areas (not supported; data is raw EPSG:3857).

## One-Page AI Summary

**What it does.** The Reference Data Service is the single source of truth for the lookup data used by MMO Catch Recording: vessels, fishing gears (with measurement characteristics), ports, species and map layers (land, ICES statistical areas, ports). It exposes a versioned, read-heavy JSON/GeoJSON API (`/api/v1/reference-data/...`) with search, filtering, sorting, pagination, and ETag caching, plus a "mobile" projection tailored to the mobile app. A manifest endpoint lists the active version of each dataset so clients can refresh only what changed.

**Data it owns.** Vessels, gears (categories, characteristics/measurements), ports, species (common and local names), map land, map statistical areas, derived map ports, the dataset manifest, and immutable versioned dataset releases. It holds no personal or transactional data.

**Capabilities it owns.** Reference data querying and projection; geospatial layer serving; dataset validation (structure, normalisation, business rules); atomic, versioned dataset publication with idempotency and concurrency control; cache hydration/refresh across instances; permission enforcement (`reference-data.read` / `reference-data.upload` / `reference-data.export`) on its own endpoints; health/readiness and OpenAPI publication.

**Capabilities it consumes.** Token validation against Microsoft Entra External ID; role/permission lookups from a User Profile / authorisation service; object storage for persistence. It does not call other business services for data.

**Select this service when** a request needs to find, list or resolve a vessel, gear, port, species or map area; needs gear measurement requirements or localised species names; needs map layers; needs to know whether reference data has changed; or needs an administrator to validate or release a new reference dataset.

**Avoid this service when** a request concerns authenticating users, user profiles or roles, user–vessel entitlements, creating or managing catch/landing/declaration records, notifications, reporting, payments or documents, record-level edits of reference data (only whole-collection replacement exists), or live external register lookups. Those belong to identity, user-profile, catch-recording, and other platform services. Note: this service is a lookup provider only — other services should store only the ids/codes they reference and call here to resolve details.
