import { describe, expect, test } from 'vitest'

import { convictValidateSigningAlgorithmList } from './validate-signing-algorithm-list.js'

describe('#convictValidateSigningAlgorithmList coerce', () => {
  test('splits a comma-separated env string into a trimmed algorithm list', () => {
    expect(
      convictValidateSigningAlgorithmList.coerce('RS256, ES256 ,PS256')
    ).toEqual(['RS256', 'ES256', 'PS256'])
  })

  test('drops empty entries produced by trailing commas', () => {
    expect(convictValidateSigningAlgorithmList.coerce('RS256,,ES256')).toEqual([
      'RS256',
      'ES256'
    ])
  })

  test('passes through a non-string value unchanged', () => {
    expect(
      convictValidateSigningAlgorithmList.coerce(['RS256', 'ES256'])
    ).toEqual(['RS256', 'ES256'])
  })
})

describe('#convictValidateSigningAlgorithmList validate', () => {
  test('accepts a list of approved asymmetric algorithms', () => {
    expect(() =>
      convictValidateSigningAlgorithmList.validate(['RS256', 'ES384'])
    ).not.toThrow()
  })

  test('rejects an empty list', () => {
    expect(() => convictValidateSigningAlgorithmList.validate([])).toThrow()
  })

  test('rejects the "none" algorithm', () => {
    expect(() =>
      convictValidateSigningAlgorithmList.validate(['none'])
    ).toThrow(/Unapproved signing algorithm/)
  })

  test('rejects symmetric HS* algorithms', () => {
    expect(() =>
      convictValidateSigningAlgorithmList.validate(['HS256'])
    ).toThrow(/Unapproved signing algorithm/)
  })
})
