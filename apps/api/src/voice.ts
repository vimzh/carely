// Bridges Gemini phone audio and manages the browser voice connection.
import { LiveRequestQueue } from '@google/adk'
import type { WSEvents, WSContext, WSMessageReceive } from 'hono/ws'

import { collectConversationEvidence, sanitizeCallerFacingText, streamCarelyVoice } from './agent'
import { browserVoiceTools, BROWSER_VOICE_INSTRUCTION } from './browser-voice-tools'
import type { ConversationAction, TranscriptEntry } from './conversation-review'
import { openRealtimeVoice } from './openai-realtime'

type VoiceEvent =
  | { type: 'error'; message: string }
  | { type: 'interrupted' }
  | { type: 'ready' }
  | { type: 'audio_item'; id: string }
  | { type: 'sources'; sources: string[] }
  | { type: 'action'; action: ConversationAction }
  | { type: 'transcript'; entry: TranscriptEntry }
  | { type: 'turn_complete' }

type VoiceStreamHandlers = {
  onAudio: (audio: Uint8Array, mimeType: string) => void
  onAction: (action: ConversationAction) => void
  onInterrupted: () => void
  onSources: (sources: string[]) => void
  onTranscript: (entry: TranscriptEntry) => void
  onTurnComplete: () => void
}

const MAX_VOICE_TEST_MS = 5 * 60 * 1000

function sendEvent(ws: WSContext, event: VoiceEvent) {
  if (ws.readyState === 1) ws.send(JSON.stringify(event))
}

async function readAudio(data: WSMessageReceive) {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer())
  if (typeof data === 'string') return null
  return new Uint8Array(data)
}

export function mergeTranscription(current: string, next: string) {
  if (!current || next.startsWith(current)) return next
  if (!next || current.startsWith(next) || current.endsWith(next)) return current
  const separator = /[\p{L}\p{N}]$/u.test(current) && /^[\p{L}\p{N}]/u.test(next) ? ' ' : ''
  return `${current}${separator}${next}`
}

export async function pumpCarelyVoice(
  sessionId: string,
  ownerEmail: string,
  queue: LiveRequestQueue,
  signal: AbortSignal,
  handlers: VoiceStreamHandlers,
) {
  const sources = new Set<string>()
  const actions: ConversationAction[] = []
  let inputTranscript = ''
  let outputTranscript = ''
  for await (const event of streamCarelyVoice(sessionId, ownerEmail, queue, signal)) {
    if (event.errorCode) throw new Error(event.errorMessage || event.errorCode)
    if (event.interrupted) {
      outputTranscript = ''
      handlers.onInterrupted()
    }
    const previousSourceCount = sources.size
    const previousActionCount = actions.length
    collectConversationEvidence(event, sources, actions)
    if (sources.size > previousSourceCount) handlers.onSources([...sources])
    for (const action of actions.slice(previousActionCount)) handlers.onAction(action)
    const inputText = event.inputTranscription?.text ?? ''
    const outputText = event.outputTranscription?.text ?? ''
    inputTranscript = mergeTranscription(inputTranscript, inputText)
    if (!event.interrupted) outputTranscript = mergeTranscription(outputTranscript, outputText)
    if (event.inputTranscription?.finished && inputTranscript.trim()) {
      handlers.onTranscript({ role: 'user', text: inputTranscript.trim() })
      inputTranscript = ''
    }
    if (event.outputTranscription?.finished && outputTranscript.trim()) {
      handlers.onTranscript({ role: 'assistant', text: sanitizeCallerFacingText(outputTranscript) })
      outputTranscript = ''
    }

    for (const part of event.content?.parts ?? []) {
      const audio = part.inlineData
      if (!audio?.data || !audio.mimeType?.startsWith('audio/')) continue
      const bytes = typeof audio.data === 'string'
        ? Uint8Array.from(Buffer.from(audio.data, 'base64'))
        : audio.data
      handlers.onAudio(bytes, audio.mimeType)
    }

    if (event.turnComplete) {
      if (inputTranscript.trim()) handlers.onTranscript({ role: 'user', text: inputTranscript.trim() })
      if (outputTranscript.trim()) handlers.onTranscript({ role: 'assistant', text: sanitizeCallerFacingText(outputTranscript) })
      inputTranscript = ''
      outputTranscript = ''
      handlers.onTurnComplete()
    }
  }
}

export function createVoiceSocketEvents(ownerEmail: string, onDone: () => void): WSEvents {
  let realtime: ReturnType<typeof openRealtimeVoice> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let currentItem = ''
  let closed = false
  const sources = new Set<string>()

  function cleanup() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    realtime?.close()
    onDone()
  }

  return {
    onOpen(_event, ws) {
      const fail = (message: string) => {
        sendEvent(ws, { type: 'error', message })
        cleanup()
        ws.close(1011, 'Voice session ended')
      }
      timeout = setTimeout(() => {
        fail('Voice tests stop after five minutes to control usage.')
      }, MAX_VOICE_TEST_MS)
      try {
        realtime = openRealtimeVoice(ownerEmail, BROWSER_VOICE_INSTRUCTION, browserVoiceTools(
          ownerEmail, (action) => sendEvent(ws, { type: 'action', action }),
          (found) => {
            for (const source of found) {
              if (sources.size >= 10) break
              sources.add(source)
            }
            if (sources.size) sendEvent(ws, { type: 'sources', sources: [...sources] })
          },
        ), {
          ready: () => sendEvent(ws, { type: 'ready' }),
          audio: (audio, item) => {
            if (ws.readyState !== 1) return
            if (currentItem !== item.id) {
              currentItem = item.id
              sendEvent(ws, { type: 'audio_item', id: item.id })
            }
            ws.send(new Uint8Array(audio))
          },
          interrupted: () => sendEvent(ws, { type: 'interrupted' }),
          transcript: (entry) => sendEvent(ws, { type: 'transcript', entry }),
          turnComplete: () => sendEvent(ws, { type: 'turn_complete' }),
          failed: fail,
        })
      } catch (error) {
        console.error('Browser voice setup failed', error instanceof Error ? error.message : String(error))
        fail('Carely could not start the voice session.')
      }
    },
    async onMessage(event) {
      if (closed) return
      if (typeof event.data === 'string') {
        try {
          const message: unknown = JSON.parse(event.data)
          if (!message || typeof message !== 'object') return
          const { type, id, playedMs } = message as Record<string, unknown>
          if (type === 'audio_interrupted' && typeof id === 'string' && typeof playedMs === 'number') {
            realtime?.truncate(id, playedMs)
          }
        } catch {
          // Browser control messages are optional and malformed messages are ignored.
        }
        return
      }
      const audio = await readAudio(event.data)
      if (!closed && audio) realtime?.append(audio)
    },
    onClose: cleanup,
    onError: cleanup,
  }
}
