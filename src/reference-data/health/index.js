import { config } from '#/config.js'
import { persistence } from '#/reference-data/persistence/index.js'
import { cacheRefresh } from '#/reference-data/cache-refresh/index.js'
import { createDependencyStatusService } from './dependency-status-service.js'

export {
  createDependencyStatusService,
  DEPENDENCY_STATUS
} from './dependency-status-service.js'

// Production composition root for this component; tests should create isolated
// instances via createDependencyStatusService().
export const dependencyStatusService = createDependencyStatusService({
  persistence,
  cacheRefresh,
  mandatoryDatasetCount: config.get('referenceData.mandatoryDatasets').length,
  // The mock Authentication Service dependency was retired in Step 05 (replaced by
  // Entra External ID + the User Profile Service); there is no longer a dependency
  // URL to probe here, so this entry always reports `disabled`, preserving the
  // existing `/health/dependencies` response shape without inventing a new probe.
  authenticationServiceUrl: null,
  probeTimeoutMs: config.get('health.dependencyProbeTimeoutMs')
})
