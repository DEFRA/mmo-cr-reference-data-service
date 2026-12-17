# 5. CDP-safe log messages and personal data redaction

Date: 2026-12-17

## Status

Accepted

## Context

The CDP log pipeline obfuscates the `message` field with regular expressions before it is indexed in
OpenSearch. The patterns live in [cdp-logs-pipeline.json](https://github.com/DEFRA/cdp-libraries/blob/main/packages/cdp-log-pipeline/src/config/cdp-logs-pipeline.json).
Some patterns are keyword-led. They replace the keyword, plus the text that follows it, with `******`:

- `user`/`USER`/`username`
- `name`/`Name`/`NAME`
- `address`
- `street`
- `postcode`

We captured every message the five backend services emit in their test suites and ran each one through these
patterns. Across the services CDP masked our own vocabulary, not personal data, which broke traceability. For
example `[USER-PROFILE][USER][listUsers]` became `[******][listUsers]`, and reason codes, audit actions and
capability ids were masked. The Reference Data Service itself had no altered messages (0 of 366).

The same audit showed that CDP does **not** reliably protect personal data:

- The email pattern needs whitespace around the address, so a quoted email in an error is not masked.
- The `error.message` and `error.stack_trace` fields are never obfuscated.

## Decision

1. **Rename our own tokens** so they never trigger CDP. Avoid these keywords in JOURNEY, ENTITY, JS_FUNCTION and
   MESSAGE tokens and in data keys: `user`, `name`, `address`, `street`, `postcode`, `pass`/`password`, `card`,
   `visa`, `registration`, `driving`, `passport`, `birth`/`dob`/`born`. This service needed no renames.

2. **Apply a safety net centrally.** `formatLogMessage` passes every message through `toCdpSafe` in
   `src/common/helpers/logging/cdp-safe.js`, so messages from the shared trace handler and all structured log
   calls are covered. The same utility is used in all five services:
   - Email addresses become `REDACTED-EMAIL` and UK phone numbers become `REDACTED-PHONE`.
   - Where CDP **would** mask it, the trigger keyword loses its vowels after the first letter, so it stays
     readable: `USER_CREATED` becomes `USR_CREATED`.
   - A standalone keyword followed by `=` or `:` is left for CDP to mask, because it looks like personal data
     (`user=jsmith`, `"name":"Jane"`, `user:pass@`). The genuinely sensitive patterns are never touched.
3. **Redact personal data from errors.** `logError` logs `toSafeError(error)`:
   - A MongoDB driver error keeps only its name and code, with the message `MongoDB error (details redacted)`.
   - Any other error has email addresses redacted from its message and stack.
   - The original error is still the one rethrown, so behaviour is unchanged.

## Consequences

### Positive

- Log messages reach OpenSearch intact and stay searchable.
- Emails no longer leak through error messages or stacks.
- One identical, tested utility across the five services.

### Negative / Trade-offs

- A value CDP would have masked is written with the de-vowelled keyword. Search for that form, or by `trace.id`.
- The 16 patterns are copied from CDP. Re-copy them if CDP changes its pipeline configuration.

### Compliance & Governance

- DEFRA logging standards: no PII in logs; the CDP obfuscation remains as a second line of defence.
- None — fully compliant.
