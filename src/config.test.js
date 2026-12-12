import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const originalEnv = { ...process.env }

async function loadConfig() {
  vi.resetModules()
  return (await import('./config.js')).config
}

describe('#config', () => {
  beforeEach(() => {
    process.env = { ...originalEnv }
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  test('loads valid local configuration with safe defaults', async () => {
    const config = await loadConfig()

    expect(config.get('port')).toBe(3001)
    expect(config.get('aws.region')).toBe('eu-west-2')
    expect(config.get('aws.endpointUrl')).toBeNull()
    expect(config.get('aws.forcePathStyle')).toBe(false)
    expect(config.get('referenceData.bucket')).toBe(
      'mmo-cr-reference-data-service'
    )
    expect(config.get('referenceData.refreshIntervalMs')).toBe(60000)
    expect(config.get('referenceData.maxUploadBytes')).toBe(26214400)
    expect(config.get('referenceData.refreshEnabled')).toBe(true)
    expect(config.get('referenceData.refreshInitialDelayMs')).toBe(0)
    expect(config.get('referenceData.hydrationTimeoutMs')).toBe(10000)
    expect(config.get('referenceData.refreshConcurrency')).toBe(3)
    expect(config.get('referenceData.mandatoryDatasets')).toEqual([
      'vessels',
      'gears',
      'ports',
      'species',
      'map-land',
      'map-statistical-areas'
    ])
    expect(config.get('referenceData.autoStartCacheRefresh')).toBe(false)
    expect(config.get('health.dependencyProbeTimeoutMs')).toBe(2000)
    expect(config.get('observability.metricsEnabled')).toBe(false)
    expect(config.get('observability.auditEnabled')).toBe(false)
    expect(config.get('entra.user.issuer')).toBeNull()
    expect(config.get('entra.user.audience')).toBeNull()
    expect(config.get('entra.user.metadataUrl')).toBeNull()
    expect(config.get('entra.staff.issuer')).toBeNull()
    expect(config.get('entra.staff.audience')).toBeNull()
    expect(config.get('entra.staff.metadataUrl')).toBeNull()
    expect(config.get('entra.allowedSigningAlgorithms')).toEqual(['RS256'])
    expect(config.get('entra.identifierClaim')).toBeNull()
    expect(config.get('entra.requestTimeoutMs')).toBe(2000)
    expect(config.get('entra.metadataRefreshIntervalSeconds')).toBe(3600)
    expect(config.get('entra.minimumRefreshIntervalSeconds')).toBe(60)
    expect(config.get('userProfileService.timeoutMs')).toBe(2000)
    expect(config.get('userProfileService.retryCount')).toBe(1)
    expect(config.get('userProfileService.retryDelayMs')).toBe(100)
    expect(config.get('authorization.serviceId')).toBeNull()
    expect(config.get('authorization.userRolesUrlTemplate')).toBeNull()
    expect(config.get('authorization.roleDefinitionsUrl')).toBeNull()
    expect(config.get('authorization.userRoleCacheTtlSeconds')).toBe(300)
    expect(config.get('authorization.userRoleCacheMaximumEntries')).toBe(1000)
    expect(config.get('authorization.roleDefinitionsCacheTtlSeconds')).toBe(300)
    expect(
      config.get('authorization.roleDefinitionsCacheMaximumStaleSeconds')
    ).toBe(900)
  })

  test('loads valid deployed-style configuration without a custom AWS endpoint', async () => {
    process.env.AWS_REGION = 'eu-west-1'
    process.env.REFERENCE_DATA_BUCKET = 'mmo-cr-reference-data-prod'
    process.env.ENTRA_USER_ISSUER = 'https://login.example.com/tenant-id/v2.0'

    const config = await loadConfig()

    expect(config.get('aws.region')).toBe('eu-west-1')
    expect(config.get('aws.endpointUrl')).toBeNull()
    expect(config.get('referenceData.bucket')).toBe(
      'mmo-cr-reference-data-prod'
    )
    expect(config.get('entra.user.issuer')).toBe(
      'https://login.example.com/tenant-id/v2.0'
    )
  })

  test('rejects an invalid port', async () => {
    process.env.PORT = '999999'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an invalid AWS endpoint URL', async () => {
    process.env.AWS_ENDPOINT_URL = 'not-a-url'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an invalid boolean for S3_FORCE_PATH_STYLE', async () => {
    process.env.S3_FORCE_PATH_STYLE = 'not-a-boolean'

    await expect(loadConfig()).rejects.toThrow()
  })

  describe('aws.forcePathStyle strict boolean parsing', () => {
    test('defaults to false when S3_FORCE_PATH_STYLE is not set', async () => {
      const config = await loadConfig()

      expect(config.get('aws.forcePathStyle')).toBe(false)
    })

    test('parses "true" as true', async () => {
      process.env.S3_FORCE_PATH_STYLE = 'true'

      const config = await loadConfig()

      expect(config.get('aws.forcePathStyle')).toBe(true)
    })

    test('parses "false" as false', async () => {
      process.env.S3_FORCE_PATH_STYLE = 'false'

      const config = await loadConfig()

      expect(config.get('aws.forcePathStyle')).toBe(false)
    })

    test.each(['not-a-boolean', 'yes', 'no', '1', '0', ''])(
      'rejects invalid value %j',
      async (value) => {
        process.env.S3_FORCE_PATH_STYLE = value

        await expect(loadConfig()).rejects.toThrow()
      }
    )
  })

  test('rejects an invalid refresh interval', async () => {
    process.env.REFERENCE_DATA_REFRESH_INTERVAL_MS = '0'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an invalid upload limit', async () => {
    process.env.REFERENCE_DATA_MAX_UPLOAD_BYTES = '-1'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an invalid hydration timeout', async () => {
    process.env.REFERENCE_DATA_HYDRATION_TIMEOUT_MS = '0'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an invalid refresh concurrency', async () => {
    process.env.REFERENCE_DATA_REFRESH_CONCURRENCY = '0'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an invalid health dependency probe timeout', async () => {
    process.env.HEALTH_DEPENDENCY_PROBE_TIMEOUT_MS = '0'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('parses METRICS_ENABLED and AUDIT_ENABLED overrides', async () => {
    process.env.METRICS_ENABLED = 'false'
    process.env.AUDIT_ENABLED = 'false'

    const config = await loadConfig()

    expect(config.get('observability.metricsEnabled')).toBe(false)
    expect(config.get('observability.auditEnabled')).toBe(false)
  })

  test('rejects a negative refresh initial delay', async () => {
    process.env.REFERENCE_DATA_REFRESH_INITIAL_DELAY_MS = '-1'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('accepts a zero refresh initial delay', async () => {
    process.env.REFERENCE_DATA_REFRESH_INITIAL_DELAY_MS = '0'

    const config = await loadConfig()

    expect(config.get('referenceData.refreshInitialDelayMs')).toBe(0)
  })

  test('parses a comma-separated mandatory dataset list', async () => {
    process.env.REFERENCE_DATA_MANDATORY_DATASETS = 'vessels,ports'

    const config = await loadConfig()

    expect(config.get('referenceData.mandatoryDatasets')).toEqual([
      'vessels',
      'ports'
    ])
  })

  test('rejects an unsupported mandatory dataset', async () => {
    process.env.REFERENCE_DATA_MANDATORY_DATASETS = 'vessels,not-a-dataset'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects the derived map-ports dataset as mandatory', async () => {
    process.env.REFERENCE_DATA_MANDATORY_DATASETS = 'map-ports'

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an empty mandatory dataset list', async () => {
    process.env.REFERENCE_DATA_MANDATORY_DATASETS = ''

    await expect(loadConfig()).rejects.toThrow()
  })

  test('rejects an empty bucket name', async () => {
    process.env.REFERENCE_DATA_BUCKET = '   '

    await expect(loadConfig()).rejects.toThrow()
  })

  test('does not include secret values in validation errors', async () => {
    process.env.AWS_ACCESS_KEY_ID = 'super-secret-access-key'
    process.env.AWS_SECRET_ACCESS_KEY = 'super-secret-secret-key'
    process.env.PORT = '999999'

    await expect(loadConfig()).rejects.toThrow()

    try {
      await loadConfig()
    } catch (error) {
      expect(String(error.message)).not.toContain('super-secret')
    }
  })

  describe('entra and User Profile Service configuration', () => {
    test('accepts valid Entra and User Profile Service overrides', async () => {
      process.env.ENTRA_USER_ISSUER = 'https://entra.example.com/tenant-id/v2.0'
      process.env.ENTRA_USER_AUDIENCE = 'api://reference-data-service'
      process.env.ENTRA_USER_OIDC_METADATA_URL =
        'https://entra.example.com/.well-known/openid-configuration'
      process.env.ENTRA_ALLOWED_ALGORITHMS = 'RS256,ES384'
      process.env.ENTRA_USER_ID_CLAIM = 'oid'
      process.env.AUTHORIZATION_SERVICE_ID = 'catch-recording'
      process.env.AUTHORIZATION_USER_ROLES_URL_TEMPLATE =
        'https://user-profile.internal.example/users/{entraObjectId}/roles'
      process.env.AUTHORIZATION_ROLE_DEFINITIONS_URL =
        'https://user-profile.internal.example/roles-definitions/services/catch-recording'

      const config = await loadConfig()

      expect(config.get('entra.user.issuer')).toBe(
        'https://entra.example.com/tenant-id/v2.0'
      )
      expect(config.get('entra.user.audience')).toBe(
        'api://reference-data-service'
      )
      expect(config.get('entra.user.metadataUrl')).toBe(
        'https://entra.example.com/.well-known/openid-configuration'
      )
      expect(config.get('entra.allowedSigningAlgorithms')).toEqual([
        'RS256',
        'ES384'
      ])
      expect(config.get('entra.identifierClaim')).toBe('oid')
      expect(config.get('authorization.serviceId')).toBe('catch-recording')
      expect(config.get('authorization.userRolesUrlTemplate')).toBe(
        'https://user-profile.internal.example/users/{entraObjectId}/roles'
      )
      expect(config.get('authorization.roleDefinitionsUrl')).toBe(
        'https://user-profile.internal.example/roles-definitions/services/catch-recording'
      )
    })

    test('rejects an invalid Entra issuer URL', async () => {
      process.env.ENTRA_USER_ISSUER = 'not-a-url'

      await expect(loadConfig()).rejects.toThrow()
    })

    test('rejects an empty Entra audience', async () => {
      process.env.ENTRA_USER_AUDIENCE = '   '

      await expect(loadConfig()).rejects.toThrow()
    })

    test('rejects an invalid Entra OIDC metadata URL', async () => {
      process.env.ENTRA_USER_OIDC_METADATA_URL = 'not-a-url'

      await expect(loadConfig()).rejects.toThrow()
    })

    describe('workforce (staff) tenant', () => {
      const STAFF = {
        ENTRA_STAFF_ISSUER: 'https://staff.example.com/staff-tenant/v2.0',
        ENTRA_STAFF_AUDIENCE: 'api://reference-data-service-staff',
        ENTRA_STAFF_OIDC_METADATA_URL:
          'https://staff.example.com/.well-known/openid-configuration'
      }

      test('accepts a complete staff tenant configuration', async () => {
        Object.assign(process.env, STAFF)

        const config = await loadConfig()

        expect(config.get('entra.staff.issuer')).toBe(STAFF.ENTRA_STAFF_ISSUER)
        expect(config.get('entra.staff.audience')).toBe(
          STAFF.ENTRA_STAFF_AUDIENCE
        )
        expect(config.get('entra.staff.metadataUrl')).toBe(
          STAFF.ENTRA_STAFF_OIDC_METADATA_URL
        )
      })

      test.each(Object.keys(STAFF))(
        'fails startup when only %s is missing from the staff set',
        async (missing) => {
          Object.assign(process.env, STAFF)
          delete process.env[missing]

          await expect(loadConfig()).rejects.toThrow(/partial/)
        }
      )

      test('fails startup when only one staff value is set', async () => {
        process.env.ENTRA_STAFF_AUDIENCE = STAFF.ENTRA_STAFF_AUDIENCE

        await expect(loadConfig()).rejects.toThrow(/partial/)
      })

      test('fails startup when the staff issuer equals the user issuer', async () => {
        Object.assign(process.env, STAFF)
        process.env.ENTRA_USER_ISSUER = STAFF.ENTRA_STAFF_ISSUER

        await expect(loadConfig()).rejects.toThrow(/must differ/)
      })

      test('rejects an invalid staff issuer URL', async () => {
        process.env.ENTRA_STAFF_ISSUER = 'not-a-url'

        await expect(loadConfig()).rejects.toThrow()
      })
    })

    describe('deprecated un-prefixed customer-tenant names', () => {
      test('falls back to ENTRA_ISSUER, ENTRA_AUDIENCE and ENTRA_OIDC_METADATA_URL', async () => {
        process.env.ENTRA_ISSUER = 'https://legacy.example.com/tenant/v2.0'
        process.env.ENTRA_AUDIENCE = 'api://legacy'
        process.env.ENTRA_OIDC_METADATA_URL =
          'https://legacy.example.com/.well-known/openid-configuration'

        const config = await loadConfig()

        expect(config.get('entra.user.issuer')).toBe(
          'https://legacy.example.com/tenant/v2.0'
        )
        expect(config.get('entra.user.audience')).toBe('api://legacy')
        expect(config.get('entra.user.metadataUrl')).toBe(
          'https://legacy.example.com/.well-known/openid-configuration'
        )
      })

      test('prefers the ENTRA_USER_* name when both are set', async () => {
        process.env.ENTRA_ISSUER = 'https://legacy.example.com/tenant/v2.0'
        process.env.ENTRA_USER_ISSUER = 'https://new.example.com/tenant/v2.0'

        const config = await loadConfig()

        expect(config.get('entra.user.issuer')).toBe(
          'https://new.example.com/tenant/v2.0'
        )
      })
    })

    test('rejects an unapproved Entra signing algorithm', async () => {
      process.env.ENTRA_ALLOWED_ALGORITHMS = 'HS256'

      await expect(loadConfig()).rejects.toThrow()
    })

    test('rejects an invalid Entra request timeout', async () => {
      process.env.ENTRA_REQUEST_TIMEOUT_MS = '0'

      await expect(loadConfig()).rejects.toThrow()
    })

    test('rejects an invalid User Profile Service role-definitions URL', async () => {
      process.env.AUTHORIZATION_ROLE_DEFINITIONS_URL = 'not-a-url'

      await expect(loadConfig()).rejects.toThrow()
    })

    test('rejects an invalid User Profile Service user-role cache TTL', async () => {
      process.env.AUTHORIZATION_USER_ROLE_CACHE_TTL_SECONDS = '0'

      await expect(loadConfig()).rejects.toThrow()
    })

    test('rejects an invalid User Profile Service role-definition cache TTL', async () => {
      process.env.AUTHORIZATION_ROLE_DEFINITIONS_CACHE_TTL_SECONDS = '0'

      await expect(loadConfig()).rejects.toThrow()
    })

    test('rejects an invalid User Profile Service timeout', async () => {
      process.env.USER_PROFILE_SERVICE_TIMEOUT_MS = '0'

      await expect(loadConfig()).rejects.toThrow()
    })
  })
})
