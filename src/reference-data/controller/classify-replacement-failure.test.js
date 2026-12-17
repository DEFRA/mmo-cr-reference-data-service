import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'
import { LOG_EVENTS } from '#/common/domain/log-events.js'
import { AUDIT_OUTCOMES } from '#/common/helpers/observability/audit.js'
import { classifyReplacementFailure } from './classify-replacement-failure.js'

describe('#classifyReplacementFailure', () => {
  test('classifies a partial failure as an error-level outcome', () => {
    expect(classifyReplacementFailure({ partialFailure: true })).toEqual({
      outcome: AUDIT_OUTCOMES.PARTIAL_FAILURE,
      event: LOG_EVENTS.COLLECTION_REPLACEMENT_PARTIAL_FAILURE,
      level: 'error'
    })
  })

  test.each([
    SERVICE_ERROR_CODES.COLLECTION_VERSION_EXISTS,
    SERVICE_ERROR_CODES.COLLECTION_MODIFIED
  ])('classifies %s as a warn-level conflict', (code) => {
    expect(classifyReplacementFailure({ code })).toEqual({
      outcome: AUDIT_OUTCOMES.CONFLICT,
      event: LOG_EVENTS.COLLECTION_REPLACEMENT_CONFLICTED,
      level: 'warn'
    })
  })

  test('classifies anything else as a warn-level failure', () => {
    expect(classifyReplacementFailure({ code: 'boom' })).toEqual({
      outcome: AUDIT_OUTCOMES.FAILURE,
      event: LOG_EVENTS.COLLECTION_REPLACEMENT_FAILED,
      level: 'warn'
    })
  })
})
