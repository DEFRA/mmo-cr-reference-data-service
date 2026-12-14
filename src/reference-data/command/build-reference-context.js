// Builds the optional, read-only cross-dataset context for upload business validation
// from the In-Memory Data Store snapshot (never from persistence or S3). Built once per
// upload request; the validation modules only ever see plain values, not the store.

import { DATASETS } from '#/common/domain/datasets.js'
import { SERVICE_ERROR_CODES } from '#/common/domain/errors.js'

// Safe against any parsed JSON: the upload has not been structurally validated yet.
function referencesAdminPort(collection) {
  const items = collection?.items
  return (
    Array.isArray(items) &&
    items.some((item) => typeof item?.adminPort?.code === 'string')
  )
}

function raiseReferenceDataUnavailable(dependency, dataset) {
  const error = new Error(
    `The ${dependency} dataset is not currently available, so ${dataset} references cannot be validated. Retry shortly.`
  )
  error.code = SERVICE_ERROR_CODES.REFERENCE_DATA_UNAVAILABLE
  error.dataset = dataset
  error.retryable = true
  throw error
}

/**
 * @param {{ dataset: string, collection: *, store: import('#/common/contracts/in-memory-data-store.js') }} params
 * @returns {{ activePortCodes?: Set<string> } | undefined} undefined when the dataset
 *   has no cross-dataset rules, or when the upload references nothing to check.
 * @throws a retryable `reference_data_unavailable` error when the upload references
 *   ports but the ports dataset is not currently loaded (the check is never skipped).
 */
export function buildReferenceContext({ dataset, collection, store }) {
  if (dataset !== DATASETS.VESSELS || !referencesAdminPort(collection)) {
    return undefined
  }

  const ports = store?.getCollection(DATASETS.PORTS)
  if (!ports) {
    raiseReferenceDataUnavailable(DATASETS.PORTS, dataset)
  }

  // Inactive ports still resolve, so they count as existing (PRD Q-3).
  const codes = (ports.items ?? []).map((port) => port.code)
  return { activePortCodes: new Set(codes) }
}
