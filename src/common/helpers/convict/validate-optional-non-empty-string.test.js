import { describe, expect, test } from 'vitest'

import { convictValidateOptionalNonEmptyString } from './validate-optional-non-empty-string.js'

describe('#convictValidateOptionalNonEmptyString', () => {
  test('accepts null', () => {
    expect(() =>
      convictValidateOptionalNonEmptyString.validate(null)
    ).not.toThrow()
  })

  test('accepts undefined', () => {
    expect(() =>
      convictValidateOptionalNonEmptyString.validate(undefined)
    ).not.toThrow()
  })

  test('accepts a non-empty string', () => {
    expect(() =>
      convictValidateOptionalNonEmptyString.validate('api://reference-data')
    ).not.toThrow()
  })

  test('rejects an empty string', () => {
    expect(() => convictValidateOptionalNonEmptyString.validate('')).toThrow()
  })

  test('rejects a whitespace-only string', () => {
    expect(() =>
      convictValidateOptionalNonEmptyString.validate('   ')
    ).toThrow()
  })

  test('rejects a non-string value', () => {
    expect(() => convictValidateOptionalNonEmptyString.validate(42)).toThrow()
  })
})
