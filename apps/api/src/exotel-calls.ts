import { timingSafeEqual } from 'node:crypto'

import { reviewConversation, type ConversationAction, type TranscriptEntry } from './conversation-review'

import { openAIKey } from './openai'

export type ExotelCall = { id: string; ownerEmail: string; deliveryId?: string; reminder?: { title: string; context: string } }

export function validExotelStreamAuth(authorization: string | undefined) {
  const secret = process.env.EXOTEL_STREAM_SECRET
  if (!secret || !authorization) return false
  const expected = Buffer.from(`Basic ${Buffer.from(`carely:${secret}`).toString('base64')}`)
  const received = Buffer.from(authorization)
  return received.length === expected.length && timingSafeEqual(received, expected)
}

async function sendToWeb(path: string, method: string, body: object, signal?: AbortSignal) {
  const secret = process.env.CARELY_AGENT_SECRET
  if (!secret) throw new Error('Telephone calls require CARELY_AGENT_SECRET')
  const address = process.env.CARELY_WEB_INTERNAL_URL ?? process.env.CARELY_WEB_ORIGIN ?? 'http://localhost:3004'
  return fetch(new URL(path, address), {
    method,
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([AbortSignal.timeout(6000), ...(signal ? [signal] : [])]),
  })
}

export async function openExotelCall(id: string, phone: string, signal: AbortSignal, deliveryId?: string, calledPhone?: string): Promise<ExotelCall | null> {
  const response = await sendToWeb('/api/telephony/calls', 'POST', { callSid: id, phone, deliveryId, calledPhone }, signal)
  if (response.status === 404 || response.status === 409) return null
  if (!response.ok) throw new Error(`Telephone call admission returned ${response.status}`)
  const body = await response.json() as Omit<ExotelCall, 'id'>
  if (!body.ownerEmail) throw new Error('Telephone call admission returned no owner')
  return { ...body, id, deliveryId }
}

export async function finishExotelCall(
  { id, ownerEmail, deliveryId }: ExotelCall,
  { transcript, sources, actions }: { transcript: TranscriptEntry[]; sources: string[]; actions: ConversationAction[] },
) {
  const opening = transcript.findIndex(({ role }) => role === 'assistant')
  const reply = deliveryId && opening >= 0 ? transcript.slice(opening + 1).find(({ role }) => role === 'user') : undefined
  const results = await Promise.allSettled([
    sendToWeb('/api/telephony/calls', 'PATCH', {
      ownerEmail, callSid: id, deliveryId, response: reply?.text,
    }),
    transcript.length ? saveConversation(id, ownerEmail, { transcript, sources, actions }) : undefined,
  ])
  for (const result of results) {
    if (result.status === 'rejected' || (result.value instanceof Response && !result.value.ok)) {
      console.error('Could not finish the Carely phone call')
    }
  }
}

async function saveConversation(callId: string, ownerEmail: string, capture: Parameters<typeof reviewConversation>[0]) {
  const review = openAIKey() ? await reviewConversation(capture).catch(() => null) : null
  return sendToWeb('/api/conversations/agent', 'POST', {
    ownerEmail, callId, channel: 'phone', ...capture, review, reviewStatus: review ? 'complete' : 'failed',
  })
}
