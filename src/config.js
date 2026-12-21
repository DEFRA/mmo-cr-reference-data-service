import convict from 'convict'
import convictFormatWithValidator from 'convict-format-with-validator'

import { convictValidateOptionalUrl } from '#/common/helpers/convict/validate-optional-url.js'
import { convictValidateNonEmptyString } from '#/common/helpers/convict/validate-non-empty-string.js'
import { convictValidateOptionalNonEmptyString } from '#/common/helpers/convict/validate-optional-non-empty-string.js'
import { convictValidatePositiveInteger } from '#/common/helpers/convict/validate-positive-integer.js'
import { convictValidateNonNegativeInteger } from '#/common/helpers/convict/validate-non-negative-integer.js'
import { convictValidateStrictBoolean } from '#/common/helpers/convict/validate-strict-boolean.js'
import { convictValidateDatasetList } from '#/common/helpers/convict/validate-dataset-list.js'
import { convictValidateSigningAlgorithmList } from '#/common/helpers/convict/validate-signing-algorithm-list.js'

convict.addFormats(convictFormatWithValidator)
convict.addFormat(convictValidateOptionalUrl)
convict.addFormat(convictValidateNonEmptyString)
convict.addFormat(convictValidateOptionalNonEmptyString)
convict.addFormat(convictValidatePositiveInteger)
convict.addFormat(convictValidateNonNegativeInteger)
convict.addFormat(convictValidateStrictBoolean)
convict.addFormat(convictValidateDatasetList)
convict.addFormat(convictValidateSigningAlgorithmList)

const isProduction = process.env.NODE_ENV === 'production'
const isTest = process.env.NODE_ENV === 'test'

export const config = convict({
  serviceVersion: {
    doc: 'The service version, this variable is injected into your docker container in CDP environments',
    format: String,
    nullable: true,
    default: null,
    env: 'SERVICE_VERSION'
  },
  host: {
    doc: 'The IP address to bind',
    format: 'ipaddress',
    default: '0.0.0.0',
    env: 'HOST'
  },
  port: {
    doc: 'The port to bind',
    format: 'port',
    default: 3001,
    env: 'PORT'
  },
  serviceName: {
    doc: 'Api Service Name',
    format: String,
    default: 'mmo-cr-reference-data-service'
  },
  staffAuthBypassEnabled: {
    doc: 'TEMPORARY, HIGH RISK. When true AND ENVIRONMENT is local or dev, tokens carrying the configured staff issuer are decoded but NOT verified (no signature, exp, iss, aud or Entra metadata checks) and their roles claim is passed to the normal staff role authorisation. Forgeable by design; for Admin UI integration testing only. Never active in any other environment, including prod. Tokens with the external-user issuer are always fully verified.',
    format: convictValidateStrictBoolean.name,
    default: false,
    env: 'STAFF_AUTH_BYPASS_ENABLED'
  },
  cdpEnvironment: {
    doc: 'The CDP environment the app is running in. With the addition of "local" for local development',
    format: [
      'local',
      'infra-dev',
      'management',
      'dev',
      'test',
      'perf-test',
      'ext-test',
      'prod'
    ],
    default: 'local',
    env: 'ENVIRONMENT'
  },
  log: {
    isEnabled: {
      doc: 'Is logging enabled',
      format: Boolean,
      default: !isTest,
      env: 'LOG_ENABLED'
    },
    level: {
      doc: 'Logging level',
      format: ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'],
      default: 'info',
      env: 'LOG_LEVEL'
    },
    redact: {
      doc: 'Log paths to redact',
      format: Array,
      default: isProduction
        ? ['req.headers.authorization', 'req.headers.cookie', 'res.headers']
        : ['req', 'res', 'responseTime']
    }
  },
  httpProxy: {
    doc: 'HTTP Proxy URL',
    format: String,
    nullable: true,
    default: null,
    env: 'HTTP_PROXY'
  },
  tracing: {
    header: {
      doc: 'CDP tracing header name',
      format: String,
      default: 'x-cdp-request-id',
      env: 'TRACING_HEADER'
    }
  },
  aws: {
    region: {
      doc: 'AWS region used for S3-compatible reference-data storage',
      format: 'non-empty-string',
      default: 'eu-west-2',
      env: 'AWS_REGION'
    },
    endpointUrl: {
      doc: 'Optional S3-compatible endpoint override, e.g. Floci for local development. Leave unset in deployed AWS environments to use the default AWS endpoint.',
      format: convictValidateOptionalUrl.name,
      nullable: true,
      default: null,
      env: 'AWS_ENDPOINT_URL'
    },
    forcePathStyle: {
      doc: 'Use path-style S3 addressing, required by Floci and most S3-compatible local emulators. Accepts only "true" or "false".',
      format: 'strict-boolean',
      default: false,
      env: 'S3_FORCE_PATH_STYLE'
    }
  },
  referenceData: {
    bucket: {
      doc: 'S3-compatible bucket name storing reference-data collections. Deployed environments must set an explicit, environment-specific value.',
      format: 'non-empty-string',
      default: 'mmo-cr-reference-data-service',
      env: 'REFERENCE_DATA_BUCKET'
    },
    refreshIntervalMs: {
      doc: 'Interval in milliseconds between reference-data cache-refresh checks',
      format: convictValidatePositiveInteger.name,
      default: 60000,
      env: 'REFERENCE_DATA_REFRESH_INTERVAL_MS'
    },
    maxUploadBytes: {
      doc: 'Maximum accepted size in bytes for a reference-data collection upload',
      format: convictValidatePositiveInteger.name,
      default: 26214400,
      env: 'REFERENCE_DATA_MAX_UPLOAD_BYTES'
    },
    refreshEnabled: {
      doc: 'Whether periodic background cache-refresh scheduling is enabled',
      format: 'strict-boolean',
      default: true,
      env: 'REFERENCE_DATA_REFRESH_ENABLED'
    },
    refreshInitialDelayMs: {
      doc: 'Delay in milliseconds before the first scheduled cache refresh after startup hydration completes',
      format: convictValidateNonNegativeInteger.name,
      default: 0,
      env: 'REFERENCE_DATA_REFRESH_INITIAL_DELAY_MS'
    },
    hydrationTimeoutMs: {
      doc: 'Maximum time in milliseconds allowed for startup cache hydration before it is treated as failed',
      format: convictValidatePositiveInteger.name,
      default: 10000,
      env: 'REFERENCE_DATA_HYDRATION_TIMEOUT_MS'
    },
    refreshConcurrency: {
      doc: 'Maximum number of datasets processed concurrently during a cache refresh',
      format: convictValidatePositiveInteger.name,
      default: 3,
      env: 'REFERENCE_DATA_REFRESH_CONCURRENCY'
    },
    mandatoryDatasets: {
      doc: 'Datasets that must be successfully hydrated before the service reports readiness',
      format: 'dataset-list',
      default: [
        'vessels',
        'gears',
        'ports',
        'species',
        'map-land',
        'map-statistical-areas'
      ],
      env: 'REFERENCE_DATA_MANDATORY_DATASETS'
    },
    autoStartCacheRefresh: {
      doc: 'Whether to automatically hydrate and start the cache-refresh scheduler when the server starts. Disabled by default in the test environment so normal test runs never require Floci/S3.',
      format: Boolean,
      default: !isTest,
      env: 'REFERENCE_DATA_AUTO_START_CACHE_REFRESH'
    }
  },
  health: {
    dependencyProbeTimeoutMs: {
      doc: 'Timeout in milliseconds for bounded health-check dependency probes (e.g. persistence reachability)',
      format: convictValidatePositiveInteger.name,
      default: 2000,
      env: 'HEALTH_DEPENDENCY_PROBE_TIMEOUT_MS'
    }
  },
  observability: {
    metricsEnabled: {
      doc: 'Whether application metrics are emitted via @defra/cdp-metrics',
      format: Boolean,
      default: !isTest,
      env: 'METRICS_ENABLED'
    },
    auditEnabled: {
      doc: 'Whether administrative audit events are emitted via @defra/cdp-auditing',
      format: Boolean,
      default: !isTest,
      env: 'AUDIT_ENABLED'
    }
  },
  // Every field is optional at the config layer so convict can still start with no
  // Entra configuration present (e.g. a not-yet-provisioned environment), but every
  // protected endpoint now enforces Entra token authentication at runtime (Step 05):
  // a missing/invalid value causes every authentication attempt to fail closed.
  entra: {
    // Customer (fisher) tenant. The legacy un-prefixed ENTRA_ISSUER / ENTRA_AUDIENCE /
    // ENTRA_OIDC_METADATA_URL names are a deprecated fallback for one release: they
    // only supply the default, so the new ENTRA_USER_* name always wins when both are set.
    user: {
      issuer: {
        doc: 'Expected Microsoft Entra External ID token issuer (iss claim) for the customer (user) tenant. Required before user authentication can be enabled. Deprecated fallback: ENTRA_ISSUER.',
        format: convictValidateOptionalUrl.name,
        nullable: true,
        default: process.env.ENTRA_ISSUER ?? null,
        env: 'ENTRA_USER_ISSUER'
      },
      audience: {
        doc: 'Expected API audience (aud claim) for customer (user) tenant access tokens intended for this service. Deprecated fallback: ENTRA_AUDIENCE.',
        format: convictValidateOptionalNonEmptyString.name,
        nullable: true,
        default: process.env.ENTRA_AUDIENCE ?? null,
        env: 'ENTRA_USER_AUDIENCE'
      },
      metadataUrl: {
        doc: 'Customer (user) tenant OpenID Connect discovery metadata document location, used to resolve signing keys. Deprecated fallback: ENTRA_OIDC_METADATA_URL.',
        format: convictValidateOptionalUrl.name,
        nullable: true,
        default: process.env.ENTRA_OIDC_METADATA_URL ?? null,
        env: 'ENTRA_USER_OIDC_METADATA_URL'
      }
    },
    // Workforce (staff) tenant. All three values set, or none (none = staff access
    // disabled). A partial set, or an issuer equal to the user issuer, fails startup.
    staff: {
      issuer: {
        doc: 'Expected Microsoft Entra workforce (staff) tenant token issuer (iss claim). Set together with the staff audience and metadata URL, or leave all three unset to disable staff access.',
        format: convictValidateOptionalUrl.name,
        nullable: true,
        default: null,
        env: 'ENTRA_STAFF_ISSUER'
      },
      audience: {
        doc: 'Expected API audience (aud claim) for workforce (staff) tenant access tokens intended for this service.',
        format: convictValidateOptionalNonEmptyString.name,
        nullable: true,
        default: null,
        env: 'ENTRA_STAFF_AUDIENCE'
      },
      metadataUrl: {
        doc: 'Workforce (staff) tenant OpenID Connect discovery metadata document location, used to resolve signing keys.',
        format: convictValidateOptionalUrl.name,
        nullable: true,
        default: null,
        env: 'ENTRA_STAFF_OIDC_METADATA_URL'
      },
      rolesClaim: {
        doc: 'Name of the staff (admin) token claim carrying the caller roles. Staff roles are taken from the validated access token instead of the User Profile Service.',
        format: convictValidateOptionalNonEmptyString.name,
        nullable: true,
        default: 'roles',
        env: 'ENTRA_STAFF_ROLES_CLAIM'
      }
    },
    allowedSigningAlgorithms: {
      doc: 'Signing algorithms accepted for Entra access tokens. Restricted to approved asymmetric algorithms only.',
      format: convictValidateSigningAlgorithmList.name,
      default: ['RS256'],
      env: 'ENTRA_ALLOWED_ALGORITHMS'
    },
    identifierClaim: {
      doc: "Name of the token claim providing the stable Entra user identifier correlated with the User Profile Service's user record.",
      format: convictValidateOptionalNonEmptyString.name,
      nullable: true,
      default: null,
      env: 'ENTRA_USER_ID_CLAIM'
    },
    requestTimeoutMs: {
      doc: 'Timeout in milliseconds for retrieving Entra OpenID Connect metadata and signing keys.',
      format: convictValidatePositiveInteger.name,
      default: 2000,
      env: 'ENTRA_REQUEST_TIMEOUT_MS'
    },
    metadataRefreshIntervalSeconds: {
      doc: 'Interval in seconds for periodic background refresh of Entra OpenID Connect metadata and signing keys.',
      format: convictValidatePositiveInteger.name,
      default: 3600,
      env: 'ENTRA_METADATA_REFRESH_INTERVAL_SECONDS'
    },
    minimumRefreshIntervalSeconds: {
      doc: 'Minimum interval in seconds enforced between controlled signing-key refreshes triggered by an unknown key, preventing refresh-storm abuse.',
      format: convictValidatePositiveInteger.name,
      default: 60,
      env: 'ENTRA_MINIMUM_REFRESH_INTERVAL_SECONDS'
    }
  },
  userProfileService: {
    timeoutMs: {
      doc: 'Timeout in milliseconds for User Profile Service requests.',
      format: convictValidatePositiveInteger.name,
      default: 2000,
      env: 'USER_PROFILE_SERVICE_TIMEOUT_MS'
    },
    retryCount: {
      doc: 'Number of bounded retries for approved transient User Profile Service failures.',
      format: convictValidateNonNegativeInteger.name,
      default: 1,
      env: 'USER_PROFILE_SERVICE_RETRY_COUNT'
    },
    retryDelayMs: {
      doc: 'Delay in milliseconds between bounded User Profile Service retries.',
      format: convictValidateNonNegativeInteger.name,
      default: 100,
      env: 'USER_PROFILE_SERVICE_RETRY_DELAY_MS'
    }
  },
  authorization: {
    serviceId: {
      doc: 'Service identifier presented to the User Profile Service when requesting role definitions and user-role data.',
      format: convictValidateOptionalNonEmptyString.name,
      nullable: true,
      default: null,
      env: 'AUTHORIZATION_SERVICE_ID'
    },
    userRolesUrlTemplate: {
      doc: "URL template for retrieving a user's assigned roles from the User Profile Service. Must contain an '{entraObjectId}' placeholder substituted with the validated token identifier.",
      format: convictValidateOptionalNonEmptyString.name,
      nullable: true,
      default: null,
      env: 'AUTHORIZATION_USER_ROLES_URL_TEMPLATE'
    },
    roleDefinitionsUrl: {
      doc: 'URL for retrieving Reference Data Service role definitions from the User Profile Service.',
      format: convictValidateOptionalUrl.name,
      nullable: true,
      default: null,
      env: 'AUTHORIZATION_ROLE_DEFINITIONS_URL'
    },
    userRoleCacheTtlSeconds: {
      doc: 'Lifetime in seconds of a cached User Profile Service user-role lookup result, bounding repeated calls without changing the authorization result beyond this window.',
      format: convictValidatePositiveInteger.name,
      default: 300,
      env: 'AUTHORIZATION_USER_ROLE_CACHE_TTL_SECONDS'
    },
    userRoleCacheMaximumEntries: {
      doc: 'Maximum number of cached user-role lookup results held at once, bounding memory use.',
      format: convictValidatePositiveInteger.name,
      default: 1000,
      env: 'AUTHORIZATION_USER_ROLE_CACHE_MAXIMUM_ENTRIES'
    },
    roleDefinitionsCacheTtlSeconds: {
      doc: 'Lifetime in seconds of a cached User Profile Service role-definition lookup result.',
      format: convictValidatePositiveInteger.name,
      default: 300,
      env: 'AUTHORIZATION_ROLE_DEFINITIONS_CACHE_TTL_SECONDS'
    },
    roleDefinitionsCacheMaximumStaleSeconds: {
      doc: 'Maximum age in seconds a stale cached role-definition result may still be used while the User Profile Service is unavailable, before authorization fails closed.',
      format: convictValidateNonNegativeInteger.name,
      default: 900,
      env: 'AUTHORIZATION_ROLE_DEFINITIONS_CACHE_MAXIMUM_STALE_SECONDS'
    }
  }
})

config.validate({ allowed: 'strict' })

const STAFF_TENANT_KEYS = ['issuer', 'audience', 'metadataUrl']

// Fail closed at startup on an unusable staff tenant configuration: the staff set is
// all-or-none, and the two tenants must never share an issuer (the issuer selects
// the tenant's verifier, so a shared issuer would make the tenant ambiguous).
function assertValidStaffTenantConfiguration() {
  const configured = STAFF_TENANT_KEYS.filter(
    (key) => config.get(`entra.staff.${key}`) !== null
  )
  if (configured.length > 0 && configured.length < STAFF_TENANT_KEYS.length) {
    throw new Error(
      'Staff Entra configuration is partial: ENTRA_STAFF_ISSUER, ENTRA_STAFF_AUDIENCE and ENTRA_STAFF_OIDC_METADATA_URL must all be set, or all be unset.'
    )
  }

  const staffIssuer = config.get('entra.staff.issuer')
  if (staffIssuer !== null && staffIssuer === config.get('entra.user.issuer')) {
    throw new Error(
      'ENTRA_STAFF_ISSUER must differ from ENTRA_USER_ISSUER: each caller kind requires its own issuer.'
    )
  }
}

assertValidStaffTenantConfiguration()
