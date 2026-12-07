import Joi from 'joi'

// Approved asymmetric JOSE signing algorithms only (SEC-002: "restrict accepted
// signing algorithms"). Deliberately excludes "none" and every symmetric HS*
// algorithm to prevent algorithm-confusion attacks against a verifier that trusts
// a public signing key.
const APPROVED_SIGNING_ALGORITHMS = new Set([
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512'
])

// Accepts a comma-separated env string or a JS array; rejects anything not an
// approved asymmetric signing algorithm identifier.
export const convictValidateSigningAlgorithmList = {
  name: 'signing-algorithm-list',
  coerce: function coerceSigningAlgorithmList(value) {
    if (typeof value === 'string') {
      return value
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    }
    return value
  },
  validate: function validateSigningAlgorithmList(value) {
    Joi.assert(value, Joi.array().items(Joi.string()).min(1).required())
    const unapproved = value.filter(
      (algorithm) => !APPROVED_SIGNING_ALGORITHMS.has(algorithm)
    )
    if (unapproved.length > 0) {
      throw new Error(
        `Unapproved signing algorithm(s): ${unapproved.join(', ')}`
      )
    }
  }
}
