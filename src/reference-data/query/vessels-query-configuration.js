// Step 16: vessel query configuration built on the Step 15 common query engine.

import { createQueryConfiguration } from './query-configuration.js'
import { DATASETS } from '#/common/domain/datasets.js'
import {
  buildVesselProjectionContext,
  projectVessel
} from './vessels-projector.js'
import {
  VESSEL_ADMIN_CUSTOM_FILTERS,
  VESSEL_ADMIN_SORT_FIELDS,
  prepareVesselRecords
} from './vessels-admin-filters.js'

const IDENTIFIER_FILTERS = [
  { param: 'cfr', field: 'cfr', caseInsensitive: true },
  { param: 'uvi', field: 'uvi', caseInsensitive: true },
  { param: 'mmsi', field: 'mmsi', caseInsensitive: false },
  { param: 'ircs', field: 'ircs', caseInsensitive: true },
  { param: 'externalMark', field: 'externalMark', caseInsensitive: true },
  {
    param: 'registrationNumber',
    field: 'registrationNumber',
    caseInsensitive: true
  }
]

export const vesselsQueryConfiguration = createQueryConfiguration({
  dataset: DATASETS.VESSELS,
  format: 'json',
  getGuid: (vessel) => vessel.id,
  exactFilters: IDENTIFIER_FILTERS.map((filter) => ({
    param: filter.param,
    caseInsensitive: filter.caseInsensitive,
    getValue: (vessel) => vessel.identifiers?.[filter.field]
  })),
  customFilters: VESSEL_ADMIN_CUSTOM_FILTERS,
  textSearchFields: [
    (vessel) => vessel.name,
    (vessel) => vessel.namePln,
    (vessel) => vessel.identifiers?.cfr,
    (vessel) => vessel.identifiers?.uvi,
    (vessel) => vessel.identifiers?.mmsi,
    (vessel) => vessel.identifiers?.ircs,
    (vessel) => vessel.identifiers?.externalMark,
    (vessel) => vessel.identifiers?.registrationNumber
  ],
  sortFields: {
    name: (vessel) => vessel.name,
    namePln: (vessel) => vessel.namePln,
    cfr: (vessel) => vessel.identifiers?.cfr,
    externalMark: (vessel) => vessel.identifiers?.externalMark,
    registrationNumber: (vessel) => vessel.identifiers?.registrationNumber,
    lengthOverallMetres: (vessel) => vessel.lengthOverallMetres,
    ...VESSEL_ADMIN_SORT_FIELDS
  },
  defaultSort: [{ field: 'name', direction: 'asc' }],
  // "status" is a free-form string (Step 04); only the literal "active" is treated
  // as the active state for the common includeInactive filter.
  activeField: (vessel) => vessel.status === 'active',
  // One representation for every `view` value (RD-2); no mobile projector.
  ignoreView: true,
  relatedDatasets: [DATASETS.PORTS],
  prepareRecords: prepareVesselRecords,
  inactiveOverrideFilters: ['status'],
  reportUnresolvedIds: true,
  buildContext: (_collection, related) =>
    buildVesselProjectionContext(related[DATASETS.PORTS]),
  recordProjector: projectVessel
})
