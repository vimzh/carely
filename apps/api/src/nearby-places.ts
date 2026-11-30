import type { CareProfile } from './care-profiles'

export function resolveRecipientLocation(profiles: CareProfile[], recipientName = '') {
  const locations = profiles.flatMap(({ id, name, address, latitude, longitude }) =>
    address && latitude !== null && longitude !== null
      ? [{ recipientId: id, recipientName: name, address, latitude, longitude }]
      : [],
  )
  if (!locations.length) return { location: null, reason: 'No home location is saved for this family.' } as const

  const cleanName = recipientName.trim().toLowerCase()
  const matches = cleanName ? locations.filter(({ recipientName }) => recipientName.toLowerCase() === cleanName) : locations
  if (matches.length === 1) return { location: matches[0]!, reason: null } as const
  if (!matches.length) return { location: null, reason: `No saved home location matches ${recipientName.trim()}.` } as const
  return {
    location: null,
    reason: `More than one home location matches. Ask which person they mean: ${matches.map(({ recipientName }) => recipientName).join(', ')}.`,
  } as const
}

type PlacesResponse = {
  places?: Array<{
    displayName?: { text?: string }
    formattedAddress?: string
    googleMapsUri?: string
    location?: { latitude?: number; longitude?: number }
  }>
  error?: { message?: string }
}

export async function searchNearbyPlaces(
  profiles: CareProfile[],
  query: string,
  recipientName = '',
  fetchPlaces: typeof fetch = fetch,
) {
  const resolved = resolveRecipientLocation(profiles, recipientName)
  if (!resolved.location) return { found: false, reason: resolved.reason, places: [] }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY
  if (!apiKey) throw new Error('GOOGLE_MAPS_API_KEY is required for nearby place searches')

  const response = await fetchPlaces('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.googleMapsUri,places.location',
    },
    body: JSON.stringify({
      textQuery: query,
      pageSize: 3,
      locationBias: {
        circle: {
          center: {
            latitude: resolved.location.latitude,
            longitude: resolved.location.longitude,
          },
          radius: 5000,
        },
      },
    }),
    signal: AbortSignal.timeout(6000),
  })
  const body = await response.json().catch(() => null) as PlacesResponse | null
  if (!response.ok) {
    throw new Error(body?.error?.message || `Google Places returned ${response.status}`)
  }

  const places = (body?.places ?? []).slice(0, 3).map((place) => ({
    name: place.displayName?.text || 'Unnamed place',
    address: place.formattedAddress || '',
    googleMapsUri: place.googleMapsUri || '',
    latitude: place.location?.latitude,
    longitude: place.location?.longitude,
  }))
  return {
    found: places.length > 0,
    searchedNear: resolved.location.address,
    recipientName: resolved.location.recipientName,
    reason: places.length ? null : 'No nearby matching places were found.',
    places,
  }
}
