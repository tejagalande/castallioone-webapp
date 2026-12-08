import locationsDataset from '../../data/india-locations.json' with { type: 'json' }

export function toSlug(value) {
  return String(value ?? '')
    .toLowerCase()
    .trim()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function cleanToken(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/[().]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildLocationIndex(dataset = locationsDataset) {
  const statesBySlug = new Map()
  const statesByLookup = new Map()
  const citiesBySlugAndState = new Map()
  const citiesByLookup = new Map()
  const metroRegionsByLookup = new Map()
  const metroRegionsBySlug = new Map()

  for (const state of dataset.states) {
    statesBySlug.set(state.slug, state)
    const stateKeys = [state.name, state.slug, state.code, ...(state.aliases || [])]
    for (const key of stateKeys) {
      const cleaned = cleanToken(key)
      if (cleaned) statesByLookup.set(cleaned, state)
    }

    for (const city of state.cities) {
      const enrichedCity = {
        ...city,
        stateId: state.id,
        stateCode: state.code,
        stateName: state.name,
        stateSlug: state.slug,
        countryId: dataset.country.id,
        countryCode: dataset.country.code,
        countryName: dataset.country.name,
      }
      citiesBySlugAndState.set(`${state.slug}/${city.slug}`, enrichedCity)

      const cityKeys = [city.name, city.slug, ...(city.aliases || [])]
      for (const key of cityKeys) {
        const cleaned = cleanToken(key)
        if (!cleaned) continue
        if (!citiesByLookup.has(cleaned)) {
          citiesByLookup.set(cleaned, [])
        }
        const list = citiesByLookup.get(cleaned)
        if (!list.some((item) => item.id === enrichedCity.id)) {
          list.push(enrichedCity)
        }
      }
    }
  }

  for (const metro of dataset.metroRegions || []) {
    metroRegionsBySlug.set(metro.slug, metro)
    const metroKeys = [metro.name, metro.slug, ...(metro.aliases || [])]
    for (const key of metroKeys) {
      const cleaned = cleanToken(key)
      if (cleaned) metroRegionsByLookup.set(cleaned, metro)
    }
  }

  return {
    dataset,
    statesBySlug,
    statesByLookup,
    citiesBySlugAndState,
    citiesByLookup,
    metroRegionsByLookup,
    metroRegionsBySlug,
  }
}

const DEFAULT_INDEX = buildLocationIndex(locationsDataset)

const REMOTE_TOKENS = new Set([
  'remote',
  'work from home',
  'wfh',
  'fully remote',
  'remote india',
  'anywhere in india',
  'pan india',
  'pan-india',
  'india remote',
])

const COUNTRY_TOKENS = new Set(['india', 'in', 'bharat'])

/**
 * Normalizes a single raw location string without EVER defaulting to Maharashtra or any guessed state.
 */
export function normalizeLocation(rawLocation, index = DEFAULT_INDEX) {
  const raw = String(rawLocation ?? '').trim()
  if (!raw) {
    return {
      status: 'invalid',
      needsReview: true,
      reason: 'empty_location',
      rawInput: raw,
      isRemote: false,
      isMetroRegion: false,
      country: index.dataset.country,
      state: null,
      city: null,
      metroRegion: null,
      candidates: [],
    }
  }

  // Reject purely numeric or punctuation-only strings (e.g., "313", "411001")
  if (/^[\d\s\-_/.,#]+$/.test(raw)) {
    return {
      status: 'invalid',
      needsReview: true,
      reason: 'numeric_only_location',
      rawInput: raw,
      isRemote: false,
      isMetroRegion: false,
      country: index.dataset.country,
      state: null,
      city: null,
      metroRegion: null,
      candidates: [],
    }
  }

  const normalizedWhole = cleanToken(raw)

  if (REMOTE_TOKENS.has(normalizedWhole)) {
    return {
      status: 'remote',
      needsReview: false,
      reason: null,
      rawInput: raw,
      isRemote: true,
      isMetroRegion: false,
      country: index.dataset.country,
      state: null,
      city: null,
      metroRegion: null,
      candidates: [],
    }
  }

  // Check metropolitan region match first (labelled with explicit scope)
  const metroHit = index.metroRegionsByLookup.get(normalizedWhole)
  if (metroHit) {
    return {
      status: 'metro_region',
      needsReview: false,
      reason: null,
      rawInput: raw,
      isRemote: false,
      isMetroRegion: true,
      country: index.dataset.country,
      state: null,
      city: null,
      metroRegion: metroHit,
      candidates: [],
    }
  }

  // Split by comma, pipe, slash, or hyphen-surrounded-by-spaces
  const rawParts = raw
    .split(/[,|/;]+|\s+-\s+/)
    .map((p) => cleanToken(p))
    .filter((p) => p && !COUNTRY_TOKENS.has(p) && !/^\d{5,6}$/.test(p))

  if (rawParts.length === 0) {
    return {
      status: 'invalid',
      needsReview: true,
      reason: 'country_only_or_unparseable',
      rawInput: raw,
      isRemote: false,
      isMetroRegion: false,
      country: index.dataset.country,
      state: null,
      city: null,
      metroRegion: null,
      candidates: [],
    }
  }

  // Detect any explicit state mentioned among parts
  let explicitState = null
  const remainingParts = []
  for (const part of rawParts) {
    const stateMatch = index.statesByLookup.get(part)
    // Special case: "delhi" or "chandigarh" or "puducherry" can be both city and state/UT
    const cityMatches = index.citiesByLookup.get(part) || []
    if (stateMatch && cityMatches.length === 0) {
      explicitState = stateMatch
    } else if (stateMatch && rawParts.length > 1 && part === rawParts[rawParts.length - 1]) {
      explicitState = stateMatch
    } else {
      remainingParts.push(part)
    }
  }

  // If the full cleaned string (e.g. "nagpur maharashtra" or "kochi kerala") has no commas, check trailing state suffix
  if (!explicitState && remainingParts.length === 1) {
    const single = remainingParts[0]
    for (const [stateKey, stateObj] of index.statesByLookup.entries()) {
      if (stateKey.length >= 4 && single.endsWith(` ${stateKey}`)) {
        const prefix = single.slice(0, single.length - stateKey.length).trim()
        if (prefix && index.citiesByLookup.has(prefix)) {
          explicitState = stateObj
          remainingParts[0] = prefix
          break
        }
      }
    }
  }

  // Try matching city tokens (preferring most specific exact match)
  let matchedCities = []
  for (const part of remainingParts) {
    if (REMOTE_TOKENS.has(part)) continue
    const metroPart = index.metroRegionsByLookup.get(part)
    if (metroPart && remainingParts.length === 1) {
      return {
        status: 'metro_region',
        needsReview: false,
        reason: null,
        rawInput: raw,
        isRemote: false,
        isMetroRegion: true,
        country: index.dataset.country,
        state: null,
        city: null,
        metroRegion: metroPart,
        candidates: [],
      }
    }
    const candidates = index.citiesByLookup.get(part)
    if (candidates && candidates.length > 0) {
      matchedCities = candidates
      break
    }
  }

  // Filter matched cities by explicit state when provided
  if (matchedCities.length > 0) {
    if (explicitState) {
      const inState = matchedCities.filter((c) => c.stateId === explicitState.id)
      if (inState.length === 1) {
        const city = inState[0]
        return {
          status: 'verified',
          needsReview: false,
          reason: null,
          rawInput: raw,
          isRemote: false,
          isMetroRegion: false,
          country: index.dataset.country,
          state: { id: city.stateId, code: city.stateCode, name: city.stateName, slug: city.stateSlug },
          city: { id: city.id, name: city.name, slug: city.slug },
          metroRegion: null,
          candidates: [],
        }
      }
      // Conflict: city exists in another state (e.g. "Kochi, Maharashtra") -> DO NOT accept wrong state!
      return {
        status: 'ambiguous',
        needsReview: true,
        reason: 'city_state_mismatch',
        rawInput: raw,
        isRemote: false,
        isMetroRegion: false,
        country: index.dataset.country,
        state: null,
        city: null,
        metroRegion: null,
        candidates: matchedCities.map((c) => ({
          city: c.name,
          citySlug: c.slug,
          state: c.stateName,
          stateSlug: c.stateSlug,
        })),
      }
    }

    // No explicit state provided: check ambiguity
    if (matchedCities.length === 1 && !matchedCities[0].ambiguousWithoutState) {
      const city = matchedCities[0]
      return {
        status: 'verified',
        needsReview: false,
        reason: null,
        rawInput: raw,
        isRemote: false,
        isMetroRegion: false,
        country: index.dataset.country,
        state: { id: city.stateId, code: city.stateCode, name: city.stateName, slug: city.stateSlug },
        city: { id: city.id, name: city.name, slug: city.slug },
        metroRegion: null,
        candidates: [],
      }
    }

    return {
      status: 'ambiguous',
      needsReview: true,
      reason: 'ambiguous_city_multiple_states',
      rawInput: raw,
      isRemote: false,
      isMetroRegion: false,
      country: index.dataset.country,
      state: null,
      city: null,
      metroRegion: null,
      candidates: matchedCities.map((c) => ({
        city: c.name,
        citySlug: c.slug,
        state: c.stateName,
        stateSlug: c.stateSlug,
      })),
    }
  }

  // State-only location (e.g. "Kerala" or "Maharashtra")
  if (explicitState && remainingParts.length === 0) {
    return {
      status: 'state_only',
      needsReview: true,
      reason: 'missing_city_state_only',
      rawInput: raw,
      isRemote: false,
      isMetroRegion: false,
      country: index.dataset.country,
      state: {
        id: explicitState.id,
        code: explicitState.code,
        name: explicitState.name,
        slug: explicitState.slug,
      },
      city: null,
      metroRegion: null,
      candidates: [],
    }
  }

  // Unknown / unmapped location — NEVER default to Maharashtra!
  return {
    status: 'unmapped',
    needsReview: true,
    reason: 'unknown_location_requires_review',
    rawInput: raw,
    isRemote: false,
    isMetroRegion: false,
    country: index.dataset.country,
    state: null,
    city: null,
    metroRegion: null,
    candidates: [],
  }
}

/**
 * Normalizes a job's location(s) supporting both single `location` string and `locations` array.
 */
export function normalizeJobLocations(rawLocation, rawLocations = [], index = DEFAULT_INDEX) {
  const inputs = []
  if (Array.isArray(rawLocations) && rawLocations.length > 0) {
    for (const loc of rawLocations) {
      if (typeof loc === 'string' && loc.trim()) inputs.push(loc.trim())
    }
  }
  if (inputs.length === 0 && typeof rawLocation === 'string' && rawLocation.trim()) {
    // Check if rawLocation is "City, State" vs "City1, City2"
    const direct = normalizeLocation(rawLocation, index)
    if (direct.status === 'verified' || direct.status === 'metro_region' || direct.status === 'remote') {
      inputs.push(rawLocation.trim())
    } else {
      const segments = rawLocation.split(/[,;/|]+/).map((s) => s.trim()).filter(Boolean)
      if (segments.length > 1) {
        // Test if segments are distinct valid cities (e.g. "Mumbai, Pune")
        const segmentResults = segments.map((seg) => normalizeLocation(seg, index))
        const verifiedSegments = segmentResults.filter((r) => r.status === 'verified')
        if (verifiedSegments.length >= 2) {
          inputs.push(...segments)
        } else {
          inputs.push(rawLocation.trim())
        }
      } else {
        inputs.push(rawLocation.trim())
      }
    }
  }

  if (inputs.length === 0) {
    const empty = normalizeLocation('', index)
    return {
      primary: empty,
      all: [empty],
      verifiedCities: [],
      needsReview: true,
      reviewReasons: [empty.reason],
    }
  }

  const results = inputs.map((item) => normalizeLocation(item, index))
  const verifiedCities = []
  const seenCityIds = new Set()

  for (const res of results) {
    if (res.status === 'verified' && res.city && !seenCityIds.has(res.city.id)) {
      seenCityIds.add(res.city.id)
      verifiedCities.push({
        cityId: res.city.id,
        city: res.city.name,
        citySlug: res.city.slug,
        stateId: res.state.id,
        state: res.state.name,
        stateSlug: res.state.slug,
        countryCode: res.country.code,
      })
    }
  }

  const primary = results.find((r) => r.status === 'verified') || results[0]
  const reviewReasons = results.filter((r) => r.needsReview && r.reason).map((r) => r.reason)

  return {
    primary,
    all: results,
    verifiedCities,
    needsReview: reviewReasons.length > 0,
    reviewReasons: Array.from(new Set(reviewReasons)),
  }
}

export function getLocationDataset() {
  return locationsDataset
}

export function getMetroRegionBySlug(metroSlug) {
  return DEFAULT_INDEX.metroRegionsBySlug.get(metroSlug) || null
}

export function getStateBySlug(stateSlug) {
  return DEFAULT_INDEX.statesBySlug.get(stateSlug) || null
}

export function getCityBySlugs(stateSlug, citySlug) {
  return DEFAULT_INDEX.citiesBySlugAndState.get(`${stateSlug}/${citySlug}`) || null
}

export function isValidStateCityPair(stateSlug, citySlug) {
  return DEFAULT_INDEX.citiesBySlugAndState.has(`${stateSlug}/${citySlug}`)
}
