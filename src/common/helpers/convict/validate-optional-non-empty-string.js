import Joi from 'joi'

// Mirrors validate-optional-url.js: tolerates null/undefined (the value is not yet
// configured) but requires a non-empty, trimmed string when one is supplied.
export const convictValidateOptionalNonEmptyString = {
  name: 'optional-non-empty-string',
  validate: function validateOptionalNonEmptyString(value) {
    if (value === null || value === undefined) {
      return
    }

    Joi.assert(value, Joi.string().trim().min(1))
  }
}
