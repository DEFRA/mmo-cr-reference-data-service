// RD-2: the single vessel response representation (replaces the former mobile
// projection). Pure, response-time only: derived fields are never persisted and the
// canonical vessel is never mutated.

// Only the literal "active" status is active (the common includeInactive rule).
export function isVesselActive(vessel) {
  return vessel.status === 'active'
}

export function resolvePln(vessel) {
  return (
    vessel.identifiers?.externalMark ??
    vessel.identifiers?.registrationNumber ??
    null
  )
}

function resolveDisplayName(vessel, pln) {
  if (typeof vessel.namePln === 'string' && vessel.namePln.trim().length > 0) {
    return vessel.namePln
  }
  if (pln) {
    return `${vessel.name} ${pln}`
  }
  return vessel.name
}

// Port name is resolved from the active ports dataset; an unresolvable code yields
// `name: null` rather than failing the read.
function resolveAdminPort(vessel, portNamesByCode) {
  const code = vessel.adminPort?.code
  if (typeof code !== 'string') {
    return null
  }
  return { code, name: portNamesByCode?.get(code) ?? null }
}

/**
 * @param {object} collection the active ports collection, or undefined when not loaded
 * @returns {{ portNamesByCode: Map<string, string> }}
 */
export function buildVesselProjectionContext(portsCollection) {
  const items = Array.isArray(portsCollection?.items)
    ? portsCollection.items
    : []
  return {
    portNamesByCode: new Map(items.map((port) => [port.code, port.name]))
  }
}

export function projectVessel(vessel, context = {}) {
  const pln = resolvePln(vessel)
  return {
    ...vessel,
    adminPort: resolveAdminPort(vessel, context.portNamesByCode),
    pln,
    cfr: vessel.identifiers?.cfr ?? null,
    displayName: resolveDisplayName(vessel, pln)
  }
}
