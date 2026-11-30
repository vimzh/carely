// Manages the browser voice connection.
import type { WSEvents, WSContext, WSMessageReceive } from 'hono/ws'

import { browserVoiceInstruction, browserVoiceTools, GUIDE_LOOKUP_TOOL } from './browser-voice-tools'
import type { ConversationAction, TranscriptEntry } from './conversation-review'
import { currentGuideVersions } from './guide-knowledge'
import { openRealtimeVoice } from './openai-realtime'

type VoiceEvent =
  | { type: 'error'; message: string }
  | { type: 'interrupted' }
  | { type: 'processing' }
  | { type: 'ready' }
  | { type: 'audio_item'; id: string }
  | { type: 'sources'; sources: string[] }
  | { type: 'action'; action: ConversationAction }
  | { type: 'transcript'; entry: TranscriptEntry }

const MAX_VOICE_TEST_MS = 5 * 60 * 1000

function sendEvent(ws: WSContext, event: VoiceEvent) {
  if (ws.readyState === 1) ws.send(JSON.stringify(event))
}

async function readAudio(data: WSMessageReceive) {
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer())
  if (typeof data === 'string') return null
  return new Uint8Array(data)
}

export function createVoiceSocketEvents(ownerEmail: string): WSEvents {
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
  }

  return {
    async onOpen(_event, ws) {
      const fail = (message: string) => {
        sendEvent(ws, { type: 'error', message })
        cleanup()
        ws.close(1011, 'Voice session ended')
      }
      timeout = setTimeout(() => {
        fail('Voice tests stop after five minutes to control usage.')
      }, MAX_VOICE_TEST_MS)
      try {
        const guides = await currentGuideVersions(ownerEmail).catch(() => [])
        if (closed) return
        realtime = openRealtimeVoice(ownerEmail, browserVoiceInstruction(guides), browserVoiceTools(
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
          processing: () => sendEvent(ws, { type: 'processing' }),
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
          failed: fail,
        }, { turnTool: GUIDE_LOOKUP_TOOL })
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
