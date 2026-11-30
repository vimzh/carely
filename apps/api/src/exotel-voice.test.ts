import { expect, test } from 'bun:test'
import type { WSContext } from 'hono/ws'

import { validExotelStreamAuth } from './exotel-calls'
import { createExotelVoiceSocketEvents } from './exotel-voice'
import type { openRealtimeVoice } from './openai-realtime'

test('authenticates and bridges an Exotel call through the family OpenAI agent', async () => {
  const previousAccount = process.env.EXOTEL_ACCOUNT_SID
  const previousSecret = process.env.EXOTEL_STREAM_SECRET
  process.env.EXOTEL_ACCOUNT_SID = 'test-account'
  process.env.EXOTEL_STREAM_SECRET = 'test-secret'
  const call = { id: 'exotel-test-call', ownerEmail: 'owner@example.test' }
  const events: { event: string; media?: { payload: string }; mark?: { name: string } }[] = []
  const appended: number[] = []
  const truncated: [string, number][] = []
  let voiceHandlers: Parameters<typeof openRealtimeVoice>[3] | undefined
  let voiceClosed = 0
  let callsFinished = 0
  let claims = 0
  const handler = createExotelVoiceSocketEvents(undefined, {
    async openExotelCall(id, phone) {
      claims += 1
      expect([id, phone]).toEqual([call.id, '+919876543210'])
      return call
    },
    async finishExotelCall(session, capture) {
      callsFinished += 1
      expect(session).toEqual(call)
      expect(capture.transcript).toEqual([{ role: 'user', text: 'Find the manual' }])
    },
    async currentGuideVersions() { return [{ id: 'manual', title: 'Saved manual', revision: 'one' }] },
    openRealtimeVoice(owner, instructions, tools, callbacks, options) {
      expect(owner).toBe(call.ownerEmail)
      expect(instructions).toContain('Saved manual')
      expect(tools[0]?.name).toBe('search_family_guides')
      expect(options?.opening).toContain('Greet the caller once')
      voiceHandlers = callbacks
      return {
        append(audio) { appended.push(audio.length) },
        truncate(id, ms) { truncated.push([id, ms]) },
        close() { voiceClosed += 1 },
      }
    },
  })
  const closed: number[] = []
  const ws = {
    readyState: 1,
    send: (value: string) => events.push(JSON.parse(value)),
    close: (code: number) => closed.push(code),
  } as unknown as WSContext
  const send = (message: object) => handler.onMessage?.(new MessageEvent('message', { data: JSON.stringify(message) }), ws)
  try {
    expect(validExotelStreamAuth('Basic invalid')).toBe(false)
    expect(validExotelStreamAuth(`Basic ${Buffer.from('carely:test-secret').toString('base64')}`)).toBe(true)
    handler.onOpen?.(new Event('open'), ws)
    const start = { event: 'start', start: {
      stream_sid: 'stream', call_sid: 'test-call', account_sid: 'test-account', from: '+919876543210',
      media_format: { encoding: 'raw', sample_rate: '8000' },
    } }
    await send(start)
    await send(start)
    expect(claims).toBe(1)
    await send({ event: 'media', stream_sid: 'stream', media: { payload: Buffer.alloc(3200).toString('base64') } })
    expect(appended).toEqual([])
    voiceHandlers!.ready()
    expect(appended).toEqual([9600])

    voiceHandlers!.audio(Buffer.alloc(9600), { id: 'reply', contentIndex: 0 })
    expect(Buffer.from(events[0]!.media!.payload, 'base64').length).toBe(3200)
    await send({ event: 'mark', stream_sid: 'stream', mark: events[1]!.mark })
    voiceHandlers!.audio(Buffer.alloc(2400), { id: 'reply', contentIndex: 0 })
    voiceHandlers!.audioDone?.('reply')
    expect(Buffer.from(events[2]!.media!.payload, 'base64').length).toBe(3200)
    voiceHandlers!.interrupted()
    expect(events.at(-1)?.event).toBe('clear')
    expect(truncated).toEqual([['reply', 200]])
    voiceHandlers!.transcript({ role: 'user', text: 'Find the manual' })
    await send({ event: 'stop', stream_sid: 'stream' })
    expect(closed).toEqual([1000])
    expect(callsFinished).toBe(1)
    expect(voiceClosed).toBe(1)
  } finally {
    clearEnv('EXOTEL_ACCOUNT_SID', previousAccount)
    clearEnv('EXOTEL_STREAM_SECRET', previousSecret)
  }
})

function clearEnv(name: string, previous: string | undefined) {
  if (previous === undefined) delete process.env[name]
  else process.env[name] = previous
}
