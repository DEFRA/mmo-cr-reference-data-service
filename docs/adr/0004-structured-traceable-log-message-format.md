# 4. Structured traceable log message format

Date: 2026-12-16

## Status

Accepted

## Context

Support and operations need to trace one request or background run across the Catch Recording services from logs alone.
Free-form log messages (`cache-refresh: refresh completed`) are inconsistent and hard to search. The service already
emits structured ECS fields and a stable `event` name (see `src/common/domain/log-events.js`); only the human-readable
message was unstructured. The same format is used by the Catch Recording Service
(DEFRA/mmo-cr-catch-recording-service#37).

## Decision

Significant functions log through one utility, `src/common/helpers/logging/trace-log.js` (`logInfo`, `logWarn`,
`logDebug`, `logError`, plus `formatLogMessage`), producing bracketed messages:

`[JOURNEY][REFERENCE][ENTITY][JS_FUNCTION][MESSAGE][extra...]`

For example `[PERSISTENCE][REFERENCE-DATA-S3][withPersistenceInstrumentation][SUCCESS][{"operation":"getCollection","dataset":"vessels","durationMs":12}]`.
The `REFERENCE` token is omitted when unknown (this service has no business reference, so it is normally absent).
Brackets and line breaks in values are stripped (prevents log forging); objects are written as JSON.

**Tokens are free-form literal strings** chosen per function (upper-kebab-case recommended), held in file-local
constants. There is no shared token registry.

**When to log:** significant functions (I/O, state changes, authentication/authorisation decisions, lifecycle) log
`SUCCESS` at the end of the `try` and `FAILURE` in the `catch` (via `logError`, which keeps the stack in the ECS `err`
field), then rethrow the same error. Expected 4xx/denials use `logWarn`.

**Existing structured fields are kept.** Call sites that already log an object with `event`, `correlationId`,
`operationId`, `dataset` etc. keep those fields; only the message string is replaced using `formatLogMessage`.
Architecture boundaries are unchanged: the S3 SDK is still imported only in `src/reference-data/persistence/`.

**Never log:** tokens, Authorization headers, JWT claims, actor/user ids, collection or dataset contents, GeoJSON,
object keys, connection details, request/response bodies or free text. Only counts, dataset names, versions, status
codes, error codes and durations.

## Consequences

### Positive

- Consistent, searchable, traceable logs from one small utility.
- Existing `event`-based alerting and tests on structured fields are unaffected.

### Negative / Trade-offs

- Message strings changed, so any external search on the old free-text messages must be updated.

### Compliance & Governance

- Aligned with the security instructions (no PII, tokens or secrets in logs). None — fully compliant.

See [ADR 0005](./0005-cdp-safe-log-messages.md) for how messages are kept safe from CDP log obfuscation and how
personal data is redacted from errors.
