export type CareProfile = {
  id: string
  name: string
  relationship: string
  address: string
  latitude: number | null
  longitude: number | null
  likes: string
  dislikes: string
  instructions: string
}

export async function readCareProfiles(ownerEmail: string, signal: AbortSignal) {
  const secret = process.env.CARELY_AGENT_SECRET
  if (!secret) throw new Error('The care profile service is not configured')
  const address = process.env.CARELY_WEB_INTERNAL_URL ?? process.env.CARELY_WEB_ORIGIN ?? 'http://localhost:3004'
  const response = await fetch(new URL('/api/contacts/agent', address), {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ownerEmail }),
    signal: AbortSignal.any([AbortSignal.timeout(4_000), signal]),
  })
  if (!response.ok) throw new Error('Could not load saved care profiles')
  const { profiles } = await response.json() as { profiles: CareProfile[] }
  return profiles
}
