// Side-effect import: registers the real Step 09 dataset validators over the Step 08 placeholders.
import './datasets/register.js'

import { config } from '#/config.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { formatLogMessage } from '#/common/helpers/logging/trace-log.js'
import { LOG_EVENTS } from '#/common/domain/log-events.js'
import { CALLER_KINDS } from '#/common/contracts/authentication-client.js'
import { isStaffAuthBypassActive } from './authentication/staff-auth-bypass.js'
import { createTenantTokenAuthenticator } from './authentication/tenant-token-authenticator.js'
import { createEntraMetadataResolver } from './authentication/entra-metadata-resolver.js'
import { createEntraTokenAuthenticator } from './authentication/entra-token-authenticator.js'
import { createUserProfileServiceClient } from './authorization/user-profile-service-client.js'
import { createRoleDefinitionsCache } from './authorization/role-definitions-cache.js'
import { createUserRoleCache } from './authorization/user-role-cache.js'
import { createRoleAuthorizationService } from './authorization/role-authorization-service.js'

export { validateCollection } from './validate-collection.js'
export {
  registerDatasetBusinessValidator,
  resolveDatasetBusinessValidator
} from './dataset-validator-registry.js'
export { VALIDATION_ISSUE_CODE } from './error-codes.js'
export { requireAuthenticatedActor } from './authentication/permission-check.js'

const logger = createLogger()
const LOG_AUTHN = 'AUTHENTICATION'
const LOG_AUTHZ = 'AUTHORIZATION'
const LOG_ENTITY_TOKEN = 'ENTRA-TOKEN'
const LOG_ENTITY_ROLE = 'ROLE'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

// Production composition root for Microsoft Entra token authentication; the sole
// component permitted to construct these concrete authenticators. One metadata
// resolver and one authenticator are built per configured tenant (customer "user"
// tenant, and the optional workforce "staff" tenant), and a thin selector routes each
// token to its tenant by issuer. Constructing them performs no network call —
// metadata/signing keys are only fetched the first time a token is verified. A tenant
// with no issuer configured is simply not registered, so its tokens fail closed.
const onAuthenticationSuccess = ({ stage, roleCount, correlationId }) =>
  logger.info(
    {
      event: LOG_EVENTS.AUTHENTICATION_STAGE_SUCCEEDED,
      stage,
      outcome: 'success',
      roleCount,
      correlationId
    },
    formatLogMessage({
      journey: LOG_AUTHN,
      entity: LOG_ENTITY_TOKEN,
      fn: 'onAuthenticationSuccess',
      message: SUCCESS,
      data: { stage }
    })
  )

const onAuthenticationFailure = ({
  stage,
  reason,
  detail,
  roleCount,
  discardedCount,
  correlationId
}) =>
  logger.warn(
    {
      event: LOG_EVENTS.AUTHENTICATION_STAGE_FAILED,
      stage,
      outcome: 'failure',
      reason,
      detail,
      roleCount,
      discardedCount,
      correlationId
    },
    formatLogMessage({
      journey: LOG_AUTHN,
      entity: LOG_ENTITY_TOKEN,
      fn: 'onAuthenticationFailure',
      message: FAILURE,
      data: { stage, reason }
    })
  )

function buildTenant(kind, configKey) {
  const issuer = config.get(`${configKey}.issuer`)
  if (issuer === null) {
    return null
  }
  const metadataResolver = createEntraMetadataResolver({
    metadataUrl: config.get(`${configKey}.metadataUrl`),
    requestTimeoutMs: config.get('entra.requestTimeoutMs'),
    metadataRefreshIntervalSeconds: config.get(
      'entra.metadataRefreshIntervalSeconds'
    ),
    minimumRefreshIntervalSeconds: config.get(
      'entra.minimumRefreshIntervalSeconds'
    )
  })
  return {
    kind,
    issuer,
    authenticator: createEntraTokenAuthenticator({
      issuer,
      audience: config.get(`${configKey}.audience`),
      allowedAlgorithms: config.get('entra.allowedSigningAlgorithms'),
      identifierClaim: config.get('entra.identifierClaim'),
      rolesClaim:
        kind === CALLER_KINDS.STAFF
          ? config.get(`${configKey}.rolesClaim`)
          : null,
      metadataResolver,
      isUnverifiedBypassActive: isStaffAuthBypassActive,
      onSuccess: onAuthenticationSuccess,
      onFailure: onAuthenticationFailure
    })
  }
}

const tokenAuthenticator = createTenantTokenAuthenticator({
  tenants: [
    buildTenant(CALLER_KINDS.USER, 'entra.user'),
    buildTenant(CALLER_KINDS.STAFF, 'entra.staff')
  ].filter(Boolean),
  onFailure: onAuthenticationFailure
})

// Production composition root for User Profile Service-backed role authorization
// (Step 04); the sole component permitted to construct this concrete client and
// service. Constructing it performs no network call — every request is only made
// when authorizeRole() is invoked.
const userProfileServiceClient = createUserProfileServiceClient({
  userRolesUrlTemplate: config.get('authorization.userRolesUrlTemplate'),
  roleDefinitionsUrl: config.get('authorization.roleDefinitionsUrl'),
  serviceId: config.get('authorization.serviceId'),
  timeoutMs: config.get('userProfileService.timeoutMs'),
  retryCount: config.get('userProfileService.retryCount'),
  retryDelayMs: config.get('userProfileService.retryDelayMs'),
  tracingHeader: config.get('tracing.header')
})

const roleDefinitionsCache = createRoleDefinitionsCache({
  ttlSeconds: config.get('authorization.roleDefinitionsCacheTtlSeconds'),
  maximumStaleSeconds: config.get(
    'authorization.roleDefinitionsCacheMaximumStaleSeconds'
  )
})

const userRoleCache = createUserRoleCache({
  ttlSeconds: config.get('authorization.userRoleCacheTtlSeconds'),
  maximumEntries: config.get('authorization.userRoleCacheMaximumEntries')
})

const roleAuthorizationService = createRoleAuthorizationService({
  client: userProfileServiceClient,
  roleDefinitionsCache,
  userRoleCache,
  onSuccess: ({
    stage,
    source,
    requiredCapability,
    roleCount,
    recognisedRoleCount,
    correlationId
  }) =>
    logger.info(
      {
        event: LOG_EVENTS.AUTHORIZATION_STAGE_SUCCEEDED,
        stage,
        outcome: 'success',
        source,
        requiredCapability,
        roleCount,
        recognisedRoleCount,
        correlationId
      },
      formatLogMessage({
        journey: LOG_AUTHZ,
        entity: LOG_ENTITY_ROLE,
        fn: 'onSuccess',
        message: SUCCESS,
        data: { stage }
      })
    ),
  onFailure: ({
    stage,
    code,
    reason,
    requiredCapability,
    roleCount,
    recognisedRoleCount,
    correlationId
  }) =>
    logger.warn(
      {
        event: LOG_EVENTS.AUTHORIZATION_STAGE_FAILED,
        stage,
        outcome: 'failure',
        code,
        reason,
        requiredCapability,
        roleCount,
        recognisedRoleCount,
        correlationId
      },
      formatLogMessage({
        journey: LOG_AUTHZ,
        entity: LOG_ENTITY_ROLE,
        fn: 'onFailure',
        message: FAILURE,
        data: { stage, reason: reason ?? code }
      })
    )
})

// Single dependency bundle injected into every controller's request-security
// extension point (`requireReadAccess`/`requireWriteAccess`), replacing the
// retired mock Authentication Service client.
export const security = { tokenAuthenticator, roleAuthorizationService }

// Establishes the Validation Module boundary; the sole future integration point with
// the Authentication Service (Step 12). Not a stateful component, so there is no
// factory/singleton composition root here — every export is a pure function.
export const validation = { name: 'validation' }
