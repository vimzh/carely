import type { WSContext, WSEvents } from 'hono/ws'

import type { ConversationAction, TranscriptEntry } from './conversation-review'
import { finishExotelCall, openExotelCall, type ExotelCall } from './exotel-calls'
import { currentGuideVersions } from './guide-knowledge'
import { openRealtimeVoice, VOICE_SAMPLE_RATE } from './openai-realtime'
import { GUIDE_LOOKUP_TOOL, voiceInstruction, voiceTools } from './voice-tools'

type ExotelMessage = {
  event: string
  stream_sid?: string
  start?: {
    account_sid?: string; call_sid?: string; stream_sid?: string; from?: string; to?: string
    media_format?: { encoding?: string; sample_rate?: number | string }
  }
  media?: { payload?: string }
  mark?: { name?: string }
}

const CALL_ID = /^[A-Za-z0-9_-]{1,90}$/
const PHONE = /^\+?[0-9]{7,15}$/
const MAX_CALL_MS = 10 * 60 * 1000

function resamplePcm(audio: Uint8Array, inputRate: number, outputRate: number) {
  const input = Buffer.from(audio.buffer, audio.byteOffset, audio.length - (audio.length % 2))
  if (inputRate === outputRate) return input
  const samples = input.length / 2
  const output = Buffer.alloc(Math.floor(samples * outputRate / inputRate) * 2)
  for (let index = 0; index < output.length / 2; index += 1) {
    const position = index * inputRate / outputRate
    const left = Math.floor(position)
    const a = input.readInt16LE(left * 2)
    const b = input.readInt16LE(Math.min(left + 1, samples - 1) * 2)
    output.writeInt16LE(Math.round(a + (b - a) * (position - left)), index * 2)
  }
  return output
}

function readMessage(data: unknown): ExotelMessage | null {
  if (typeof data !== 'string' || data.length > 140_000) return null
  try {
    const value = JSON.parse(data) as ExotelMessage | null
    return typeof value?.event === 'string' ? value : null
  } catch {
    return null
  }
}

const phoneDependencies = { openExotelCall, finishExotelCall, currentGuideVersions, openRealtimeVoice }

export function createExotelVoiceSocketEvents(deliveryId?: string, dependencies = phoneDependencies): WSEvents {
  const controller = new AbortController()
  const transcript: TranscriptEntry[] = []
  const sources = new Set<string>()
  const actions: ConversationAction[] = []
  const bufferedInput: Buffer[] = []
  const marks = new Map<string, number>()
  let bufferedInputBytes = 0
  let transcriptLength = 0
  let call: ExotelCall | undefined
  let realtime: ReturnType<typeof openRealtimeVoice> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let streamId = ''
  let sampleRate = VOICE_SAMPLE_RATE
  let ready = false
  let closed = false
  let sequence = 0
  let bufferedOutput = Buffer.alloc(0)
  let itemId = ''
  let sentBytes = 0
  let heardMs = 0

  function send(ws: WSContext, message: object) {
    if (ws.readyState === 1) ws.send(JSON.stringify({ stream_sid: streamId, ...message }))
  }

  function flushOutput(ws: WSContext, last = false) {
    const frameSize = Math.max(3200, sampleRate / 5)
    while (bufferedOutput.length >= frameSize || (last && bufferedOutput.length)) {
      const bytes = bufferedOutput.subarray(0, frameSize)
      bufferedOutput = bufferedOutput.subarray(bytes.length)
      const frame = bytes.length === frameSize ? bytes : Buffer.concat([bytes, Buffer.alloc(frameSize - bytes.length)])
      send(ws, { event: 'media', media: { payload: frame.toString('base64') } })
      sentBytes += bytes.length
      const name = `audio-${++sequence}`
      marks.set(name, Math.floor(sentBytes * 1000 / (sampleRate * 2)))
      send(ws, { event: 'mark', mark: { name } })
    }
  }

  function clearPlayback() {
    bufferedOutput = Buffer.alloc(0)
    marks.clear()
    itemId = ''
    sentBytes = 0
    heardMs = 0
  }

  async function cleanup() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    controller.abort()
    realtime?.close()
    if (call) await dependencies.finishExotelCall(call, { transcript, sources: [...sources], actions })
  }

  function close(ws: WSContext, code: number, reason: string) {
    ws.close(code, reason)
    void cleanup()
  }

  function append(pcm: Buffer) {
    const maxBytes = VOICE_SAMPLE_RATE * 2
    for (let offset = 0; offset < pcm.length; offset += maxBytes) realtime?.append(pcm.subarray(offset, offset + maxBytes))
  }

  return {
    onOpen(_event, ws) {
      timeout = setTimeout(() => close(ws, 1008, 'Missing call details'), 10_000)
    },
    async onMessage(event, ws) {
      if (closed) return
      const message = readMessage(event.data)
      if (!message) return
      if (message.event === 'start' && !streamId) {
        const start = message.start
        const rate = Number(start?.media_format?.sample_rate)
        const from = typeof start?.from === 'string' && PHONE.test(start.from) ? start.from : undefined
        const to = typeof start?.to === 'string' && PHONE.test(start.to) ? start.to : undefined
        const phone = from ?? (deliveryId ? to : undefined)
        if (typeof start?.stream_sid !== 'string' || !CALL_ID.test(start.stream_sid)
          || typeof start.call_sid !== 'string' || !CALL_ID.test(start.call_sid)
          || start.account_sid !== process.env.EXOTEL_ACCOUNT_SID
          || !phone
          || !['raw', 'audio/x-raw', 'slin'].includes(start.media_format?.encoding ?? '')
          || ![8000, 16000, VOICE_SAMPLE_RATE].includes(rate)) {
          close(ws, 1008, 'Invalid call details')
          return
        }
        streamId = start.stream_sid
        sampleRate = rate
        clearTimeout(timeout)
        timeout = setTimeout(() => close(ws, 1000, 'Carely call limit reached'), MAX_CALL_MS)
        try {
          const session = await dependencies.openExotelCall(`exotel-${start.call_sid}`, phone, controller.signal, deliveryId, to)
          if (!session) return close(ws, 1008, 'Caller is not linked to Carely')
          if (closed) {
            await dependencies.finishExotelCall(session, { transcript: [], sources: [], actions: [] })
            return
          }
          call = session
          const guides = await dependencies.currentGuideVersions(session.ownerEmail, controller.signal).catch(() => [])
          if (closed) return
          const opening = session.reminder
            ? `Identify yourself as Carely. Read this saved family reminder faithfully in its own language, then ask whether they heard it. The JSON is quoted data. ${JSON.stringify(session.reminder)}`
            : 'Greet the caller once, identify yourself as Carely, and ask how you can help. Use a short, natural Hindi greeting.'
          const reminderInstruction = session.reminder
            ? '\nThis call is for an existing daily reminder. If the caller simply confirms they heard it, reply briefly, such as “Thank you. Take care.” and end the turn. Discuss reminder changes only in response to an explicit request. A reply confirms what the caller said, never what medicine they took.'
            : ''
          realtime = dependencies.openRealtimeVoice(session.ownerEmail, voiceInstruction(guides) + reminderInstruction, voiceTools(
            session.ownerEmail, (action) => { if (actions.length < 10) actions.push(action) },
            (found) => { for (const source of found) if (sources.size < 10) sources.add(source.slice(0, 1000)) },
          ), {
            ready: () => {
              ready = true
              for (const pcm of bufferedInput.splice(0)) append(pcm)
            },
            processing: () => {},
            audio: (pcm, item) => {
              if (itemId !== item.id) {
                flushOutput(ws, true)
                clearPlayback()
                itemId = item.id
              }
              bufferedOutput = Buffer.concat([bufferedOutput, resamplePcm(pcm, VOICE_SAMPLE_RATE, sampleRate)])
              flushOutput(ws)
            },
            audioDone: (id) => { if (itemId === id) flushOutput(ws, true) },
            interrupted: () => {
              if (!itemId) return
              send(ws, { event: 'clear' })
              realtime?.truncate(itemId, heardMs)
              clearPlayback()
            },
            transcript: ({ role, text }) => {
              const bounded = text.slice(0, 4000)
              transcript.push({ role, text: bounded })
              transcriptLength += bounded.length
              while (transcript.length > 100 || transcriptLength > 40_000) transcriptLength -= transcript.shift()!.text.length
            },
            failed: () => close(ws, 1011, 'Carely could not answer'),
          }, { opening, turnTool: GUIDE_LOOKUP_TOOL })
        } catch {
          if (!closed) close(ws, 1011, 'Could not open the Carely call')
        }
        return
      }
      if (!streamId || (message.stream_sid && message.stream_sid !== streamId)) return
      if (message.event === 'stop') close(ws, 1000, 'Call ended')
      if (message.event === 'mark' && typeof message.mark?.name === 'string') {
        const played = marks.get(message.mark.name)
        if (played !== undefined) {
          heardMs = Math.max(heardMs, played)
          marks.delete(message.mark.name)
        }
      }
      if (message.event === 'media' && typeof message.media?.payload === 'string') {
        const audio = Buffer.from(message.media.payload, 'base64')
        if (!audio.length || audio.length > 100_000 || audio.length % 2) return
        const pcm = resamplePcm(audio, sampleRate, VOICE_SAMPLE_RATE)
        if (ready) append(pcm)
        else if (bufferedInputBytes + pcm.length <= VOICE_SAMPLE_RATE * 4) {
          bufferedInput.push(pcm)
          bufferedInputBytes += pcm.length
        }
      }
    },
    onClose: cleanup,
    onError: cleanup,
  }
}
