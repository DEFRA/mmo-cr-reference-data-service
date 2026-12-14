import { describe, expect, test } from 'vitest'

import {
  buildVesselProjectionContext,
  projectVessel
} from './vessels-projector.js'

const BASE_VESSEL = {
  id: '73168db4-1996-46f8-91cb-2288fe2e689c',
  name: 'ACHILLES',
  namePln: null,
  identifiers: {
    cfr: 'GBR000A1234',
    uvi: null,
    mmsi: '232001234',
    ircs: 'MABC7',
    externalMark: 'PH1234',
    registrationNumber: 'PH1234'
  },
  administration: 'England',
  adminPort: { code: 'GBPLY' },
  typeCode: 'FISHING',
  registrationCountryCode: 'GBR',
  lengthOverallMetres: 8.74,
  status: 'active',
  activeFrom: '2015-03-17',
  activeTo: null
}

describe('#projectVessel', () => {
  test('preserves GUID, CFR, and length', () => {
    const projected = projectVessel(BASE_VESSEL)
    expect(projected.id).toBe(BASE_VESSEL.id)
    expect(projected.cfr).toBe('GBR000A1234')
    expect(projected.lengthOverallMetres).toBe(8.74)
  })

  test('uses namePln for displayName when present', () => {
    const projected = projectVessel({
      ...BASE_VESSEL,
      namePln: 'ACHILLES PH1234'
    })
    expect(projected.displayName).toBe('ACHILLES PH1234')
  })

  test('falls back to name + pln when namePln absent', () => {
    const projected = projectVessel(BASE_VESSEL)
    expect(projected.displayName).toBe('ACHILLES PH1234')
  })

  test('falls back to name only when no pln is available', () => {
    const projected = projectVessel({
      ...BASE_VESSEL,
      identifiers: {
        ...BASE_VESSEL.identifiers,
        externalMark: null,
        registrationNumber: null
      }
    })
    expect(projected.displayName).toBe('ACHILLES')
    expect(projected.pln).toBeNull()
  })

  test('uses externalMark as pln precedence over registrationNumber', () => {
    const projected = projectVessel({
      ...BASE_VESSEL,
      identifiers: {
        ...BASE_VESSEL.identifiers,
        externalMark: 'EXT1',
        registrationNumber: 'REG1'
      }
    })
    expect(projected.pln).toBe('EXT1')
  })

  test('falls back to registrationNumber when externalMark absent', () => {
    const projected = projectVessel({
      ...BASE_VESSEL,
      identifiers: {
        ...BASE_VESSEL.identifiers,
        externalMark: null,
        registrationNumber: 'REG1'
      }
    })
    expect(projected.pln).toBe('REG1')
  })

  test('cfr is null when absent', () => {
    const projected = projectVessel({
      ...BASE_VESSEL,
      identifiers: { ...BASE_VESSEL.identifiers, cfr: null }
    })
    expect(projected.cfr).toBeNull()
  })

  test('does not mutate the canonical vessel', () => {
    const clone = JSON.parse(JSON.stringify(BASE_VESSEL))
    projectVessel(BASE_VESSEL)
    expect(BASE_VESSEL).toEqual(clone)
  })

  test('keeps every stored field alongside the derived fields', () => {
    const projected = projectVessel(BASE_VESSEL)

    expect(projected).toMatchObject({
      ...BASE_VESSEL,
      adminPort: { code: 'GBPLY', name: null },
      pln: 'PH1234',
      cfr: 'GBR000A1234',
      displayName: 'ACHILLES PH1234'
    })
    expect(projected.identifiers).toEqual(BASE_VESSEL.identifiers)
  })

  test('treats a blank namePln as absent', () => {
    expect(projectVessel({ ...BASE_VESSEL, namePln: '   ' }).displayName).toBe(
      'ACHILLES PH1234'
    )
  })

  test('tolerates absent identifiers', () => {
    const { identifiers: _omitted, ...withoutIdentifiers } = BASE_VESSEL
    const projected = projectVessel(withoutIdentifiers)

    expect(projected.pln).toBeNull()
    expect(projected.cfr).toBeNull()
    expect(projected.displayName).toBe('ACHILLES')
  })

  test('does not add search helper fields', () => {
    expect(Object.keys(projectVessel(BASE_VESSEL)).sort()).toEqual(
      [...Object.keys(BASE_VESSEL), 'pln', 'cfr', 'displayName'].sort()
    )
  })

  describe('adminPort', () => {
    const context = buildVesselProjectionContext({
      items: [{ code: 'GBPLY', name: 'Plymouth' }]
    })

    test('resolves the port name from the active ports', () => {
      expect(projectVessel(BASE_VESSEL, context).adminPort).toEqual({
        code: 'GBPLY',
        name: 'Plymouth'
      })
    })

    test('returns name null when the code is no longer in the ports dataset', () => {
      expect(
        projectVessel({ ...BASE_VESSEL, adminPort: { code: 'GONE' } }, context)
          .adminPort
      ).toEqual({ code: 'GONE', name: null })
    })

    test('returns name null when the ports dataset is not loaded', () => {
      expect(
        projectVessel(BASE_VESSEL, buildVesselProjectionContext(undefined))
          .adminPort
      ).toEqual({ code: 'GBPLY', name: null })
    })

    test.each([null, undefined])(
      'returns null when adminPort is %s',
      (value) => {
        expect(
          projectVessel({ ...BASE_VESSEL, adminPort: value }, context).adminPort
        ).toBeNull()
      }
    )

    test('does not write the resolved name back to the stored vessel', () => {
      const stored = structuredClone(BASE_VESSEL)
      projectVessel(stored, context)
      expect(stored.adminPort).toEqual({ code: 'GBPLY' })
    })
  })
})
