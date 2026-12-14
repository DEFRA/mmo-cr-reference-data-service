import { DATASET_ROUTE_PATHS } from '#/common/domain/route-paths.js'
import { createCollectionRouteController } from '#/reference-data/controller/collection-route-controller.js'
import { query } from '#/reference-data/query/index.js'
import { vesselsQueryConfiguration } from '#/reference-data/query/vessels-query-configuration.js'
import { createVesselsExportController } from '#/reference-data/controller/vessels-export-controller.js'
import { security } from '#/reference-data/validation/index.js'
import { DATASETS } from '#/common/domain/datasets.js'

const { collectionHandler, itemHandler } = createCollectionRouteController({
  config: vesselsQueryConfiguration,
  query,
  security
})

const { exportHandler } = createVesselsExportController({
  config: vesselsQueryConfiguration,
  query,
  security
})

// `format` is the only export selector; without it the request is the ordinary JSON
// collection query. Any `format` value (including an unsupported one) is the export
// handler's to validate, so it can never fall through to the JSON path.
function vesselsCollectionHandler(request, h) {
  return request.query.format === undefined
    ? collectionHandler(request, h)
    : exportHandler(request, h)
}

const basePath = DATASET_ROUTE_PATHS[DATASETS.VESSELS]

export const vesselsCollection = {
  method: 'GET',
  path: basePath,
  handler: vesselsCollectionHandler
}

export const vesselsItem = {
  method: 'GET',
  path: `${basePath}/{id}`,
  handler: itemHandler
}
