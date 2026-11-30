import { createHash } from 'node:crypto'

import type { TranscriptEntry } from './conversation-review'
import { openAIKey } from './openai'

export const VOICE_SAMPLE_RATE = 24_000
export const OPENAI_REALTIME_MODEL = 'gpt-realtime-2.1'

export type RealtimeTool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  run: (input: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>
}

type AudioItem = { id: string; contentIndex: number }

type RealtimeHandlers = {
  ready: () => void
  processing: () => void
  audio: (bytes: Uint8Array, item: AudioItem) => void
  audioDone?: (itemId: string) => void
  interrupted: () => void
  transcript: (entry: TranscriptEntry) => void
  failed: (message: string) => void
}

// The API runs on Bun, whose WebSocket constructor accepts request headers.
const BunWebSocket = WebSocket as unknown as {
  new (url: string, options: Bun.WebSocketOptions): WebSocket
}

type OpenAIEvent = {
  type?: string
  delta?: string
  transcript?: string
  item_id?: string
  content_index?: number
  response?: {
    status?: string
    output?: Array<{ type: string; call_id?: string; name?: string; arguments?: string }>
  }
  error?: { code?: string; type?: string }
}

export function realtimeSessionUpdate(instructions: string, tools: RealtimeTool[], automaticReplies = true) {
  return {
    type: 'session.update',
    session: {
      type: 'realtime',
      instructions,
      reasoning: { effort: 'low' },
      output_modalities: ['audio'],
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: VOICE_SAMPLE_RATE },
          transcription: { model: 'gpt-transcribe' },
          turn_detection: {
            type: 'semantic_vad',
            eagerness: 'medium',
            interrupt_response: true,
            create_response: automaticReplies,
          },
        },
        output: { format: { type: 'audio/pcm', rate: VOICE_SAMPLE_RATE }, voice: 'marin' },
      },
      tools: tools.map(({ name, description, parameters }) => ({
        type: 'function', name, description, parameters,
      })),
    },
  }
}

export function openRealtimeVoice(
  ownerEmail: string,
  instructions: string,
  tools: RealtimeTool[],
  handlers: RealtimeHandlers,
  options: {
    turnTool?: string
    opening?: string
    connect?: (url: string, headers: Record<string, string>) => WebSocket
  } = {},
) {
  const apiKey = openAIKey()
  if (!apiKey) throw new Error('Voice mode needs an OpenAI API key.')

  const model = process.env.CARELY_OPENAI_REALTIME_MODEL?.trim() || OPENAI_REALTIME_MODEL
  const url = new URL('wss://api.openai.com/v1/realtime')
  url.searchParams.set('model', model)
  const connect = options.connect ?? ((address, headers) => new BunWebSocket(address, { headers }))
  const socket = connect(url.href, {
    authorization: `Bearer ${apiKey}`,
    'OpenAI-Safety-Identifier': createHash('sha256').update(ownerEmail).digest('hex'),
  })

  const controller = new AbortController()
  const seenCalls = new Set<string>()
  const audioItems = new Map<string, { bytes: number; contentIndex: number }>()
  let ready = false
  let speechGeneration = 0

  const startup = setTimeout(() => fail('The voice connection timed out. Please try again.'), 15_000)

  function send(event: object) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event))
  }

  function close() {
    if (controller.signal.aborted) return
    clearTimeout(startup)
    controller.abort()
    socket.close()
  }

  function fail(message: string) {
    if (controller.signal.aborted) return
    close()
    handlers.failed(message)
  }

  async function completeResponse(event: OpenAIEvent) {
    if (event.response?.status === 'failed') {
      fail('Carely could not finish the voice response. Please try again.')
      return
    }
    if (event.response?.status !== 'completed') return
    const generation = speechGeneration
    let completedTool = false
    for (const call of event.response.output ?? []) {
      if (call.type !== 'function_call' || !call.call_id || seenCalls.has(call.call_id)) continue
      seenCalls.add(call.call_id)
      completedTool = true
      let output: unknown
      try {
        const tool = tools.find(({ name }) => name === call.name)
        const input: unknown = JSON.parse(call.arguments || '{}')
        if (!tool || typeof input !== 'object' || !input || Array.isArray(input)) throw new Error('Invalid tool call')
        output = await tool.run(input as Record<string, unknown>, controller.signal)
      } catch (error) {
        console.error('Carely voice tool failed', call.name, error instanceof Error ? error.message : String(error))
        output = { error: 'That action is unavailable right now.' }
      }
      if (controller.signal.aborted) return
      send({
        type: 'conversation.item.create',
        item: { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(output ?? null) },
      })
    }
    if (completedTool && generation === speechGeneration) send({ type: 'response.create' })
  }

  socket.addEventListener('open', () => send(realtimeSessionUpdate(instructions, tools, !options.turnTool)))
  socket.addEventListener('message', (message) => {
    if (controller.signal.aborted || typeof message.data !== 'string') return
    let event: OpenAIEvent
    try {
      event = JSON.parse(message.data) as OpenAIEvent
    } catch {
      fail('Carely received an invalid voice response.')
      return
    }
    switch (event.type) {
      case 'session.updated':
        if (ready) return
        ready = true
        clearTimeout(startup)
        if (options.opening) send({ type: 'response.create', response: { instructions: options.opening, tool_choice: 'none' } })
        handlers.ready()
        break
      case 'response.output_audio.delta':
        if (event.delta && event.item_id) {
          const bytes = Buffer.from(event.delta, 'base64')
          const contentIndex = event.content_index ?? 0
          const previous = audioItems.get(event.item_id)?.bytes ?? 0
          audioItems.set(event.item_id, { bytes: previous + bytes.length, contentIndex })
          // The browser can only be playing the most recent few speech items.
          if (audioItems.size > 8) {
            const oldest = audioItems.keys().next().value
            if (oldest !== undefined) audioItems.delete(oldest)
          }
          handlers.audio(bytes, { id: event.item_id, contentIndex })
        }
        break
      case 'response.output_audio.done':
        if (event.item_id) handlers.audioDone?.(event.item_id)
        break
      case 'input_audio_buffer.speech_started':
        speechGeneration += 1
        handlers.interrupted()
        break
      case 'input_audio_buffer.committed':
        handlers.processing()
        if (options.turnTool) {
          send({
            type: 'response.create',
            response: {
              output_modalities: ['text'],
              tool_choice: { type: 'function', name: options.turnTool },
            },
          })
        }
        break
      case 'conversation.item.input_audio_transcription.completed':
      case 'response.output_audio_transcript.done':
        if (event.transcript?.trim()) handlers.transcript({
          role: event.type === 'response.output_audio_transcript.done' ? 'assistant' : 'user',
          text: event.transcript.trim(),
        })
        break
      case 'response.done':
        void completeResponse(event).catch(() => fail('Carely could not finish the voice response.'))
        break
      case 'error':
        console.error('OpenAI Realtime error', event.error?.code ?? event.error?.type ?? 'unknown')
        fail('OpenAI could not run the voice session. Check the key and model access, then retry.')
        break
    }
  })
  socket.addEventListener('error', () => fail('Could not connect to OpenAI Realtime.'))
  socket.addEventListener('close', () => fail('The voice connection ended unexpectedly.'))

  return {
    append(audio: Uint8Array) {
      if (ready && audio.length > 0 && audio.length <= VOICE_SAMPLE_RATE * 2) {
        send({ type: 'input_audio_buffer.append', audio: Buffer.from(audio).toString('base64') })
      }
    },
    truncate(itemId: string, playedMs: number) {
      const item = audioItems.get(itemId)
      if (!item || !Number.isFinite(playedMs) || playedMs < 0) return
      const durationMs = Math.floor(item.bytes * 1000 / (VOICE_SAMPLE_RATE * 2))
      audioItems.delete(itemId)
      send({
        type: 'conversation.item.truncate',
        item_id: itemId,
        content_index: item.contentIndex,
        audio_end_ms: Math.min(Math.floor(playedMs), durationMs),
      })
    },
    close,
  }
}
