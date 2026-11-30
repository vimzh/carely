import { expect, spyOn, test } from 'bun:test'

process.env.CARELY_API_DATABASE_PATH ??= ':memory:'

const { currentGuideMatches, guideIndexVersions, indexVoiceGuide, removeVoiceGuide, searchVoiceGuides } = await import('./guide-knowledge')
const { openRealtimeVoice } = await import('./openai-realtime')
const { publicSearchQuery } = await import('./voice-web-search')

class ProviderSocket extends EventTarget {
  readyState: number = WebSocket.OPEN
  sent: Record<string, unknown>[] = []

  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close() {
    this.readyState = WebSocket.CLOSED
  }

  receive(data: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
  }
}

test('checks the guide before replying to a voice turn and handles an interruption', async () => {
  const previous = process.env.OPENAI_API_KEY
  process.env.OPENAI_API_KEY = 'test-key'
  const socket = new ProviderSocket()
  const output: string[] = []
  const voice = openRealtimeVoice('owner@example.test', 'Guide instructions', [{
    name: 'search_family_guides',
    description: 'Search saved guides',
    parameters: { type: 'object' },
    run: async ({ query }) => ({ passage: query }),
  }], {
    ready: () => output.push('ready'),
    processing: () => output.push('processing'),
    audio: (bytes, item) => output.push(`${item.id}:${bytes.length}`),
    interrupted: () => output.push('interrupted'),
    transcript: ({ text }) => output.push(text),
    failed: (error) => output.push(error),
  }, {
    turnTool: 'search_family_guides',
    connect: (_url, headers) => {
      expect(headers.authorization).toBe('Bearer test-key')
      expect(headers['OpenAI-Safety-Identifier']).not.toContain('@')
      return socket as unknown as WebSocket
    },
  })

  try {
    socket.dispatchEvent(new Event('open'))
    voice.append(new Uint8Array(4))
    expect(socket.sent.map(({ type }) => type)).toEqual(['session.update'])
    expect(socket.sent[0].session).toMatchObject({
      audio: { input: { turn_detection: { eagerness: 'medium', create_response: false, interrupt_response: true } } },
    })
    expect(output).toEqual([])

    socket.receive({ type: 'session.updated' })
    voice.append(new Uint8Array(4))
    socket.receive({ type: 'input_audio_buffer.committed', item_id: 'question' })
    expect(socket.sent.at(-1)).toEqual({
      type: 'response.create',
      response: { output_modalities: ['text'], tool_choice: { type: 'function', name: 'search_family_guides' } },
    })
    socket.receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'What is E2?' })
    socket.receive({
      type: 'response.done',
      response: { status: 'completed', output: [{
        type: 'function_call', call_id: 'guide-call', name: 'search_family_guides', arguments: '{"query":"E2"}',
      }] },
    })
    await Bun.sleep(0)
    expect(socket.sent.slice(-2)).toEqual([
      { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: 'guide-call', output: '{"passage":"E2"}' } },
      { type: 'response.create' },
    ])

    socket.receive({
      type: 'response.output_audio.delta',
      item_id: 'spoken-result',
      content_index: 0,
      delta: Buffer.alloc(4_800).toString('base64'),
    })
    socket.receive({ type: 'input_audio_buffer.speech_started' })
    voice.truncate('spoken-result', 25)
    expect(socket.sent.at(-1)).toEqual({
      type: 'conversation.item.truncate', item_id: 'spoken-result', content_index: 0, audio_end_ms: 25,
    })
    expect(output).toEqual(['ready', 'processing', 'What is E2?', 'spoken-result:4800', 'interrupted'])
  } finally {
    voice.close()
    if (previous === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previous
  }
})

test('returns passages only for current versions from the signed-in family', () => {
  const hit = (revision: string, text: string) => ({
    attributes: { guide_version: revision },
    filename: 'washer.pdf',
    content: [{ type: 'text', text }],
  })
  expect(currentGuideMatches([
    hit('washer:old', 'old answer'),
    hit('other-family:current', 'different family'),
    hit('deleted:current', 'deleted answer'),
    hit('washer:current', 'E2 means the filter needs checking.'),
  ], [{ id: 'washer', title: 'Washer manual', revision: 'current' }])).toEqual([{
    guide: 'Washer manual',
    file: 'washer.pdf',
    passage: 'E2 means the filter needs checking.',
  }])
})

test('requires a model for device web lookup and rejects common private identifiers', () => {
  expect(publicSearchQuery({ kind: 'device', brand: 'Example', question: 'What does E2 mean?' })).toBeNull()
  expect(publicSearchQuery({ kind: 'general', question: 'Find help for owner@example.com' })).toBeNull()
  expect(publicSearchQuery({ kind: 'device', brand: 'Example', model: 'WD-8', question: 'What does E2 mean?' }))
    .toBe('Example WD-8: What does E2 mean?')
})

test('serves a current sample guide without a vector store', async () => {
  const previous = process.env.CARELY_AGENT_SECRET
  process.env.CARELY_AGENT_SECRET = 'test-secret'
  const sample = { id: 'oven', title: 'Oven dial', revision: 'sample', sampleText: 'OFF is at the top.' }
  let guides: { id: string; title: string; revision: string; sampleText?: string }[] = [sample]
  const fakeFetch = async (request: Parameters<typeof fetch>[0]) => {
    expect(new URL(String(request)).pathname).toBe('/api/guides/agent')
    return Response.json({ guides })
  }
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fakeFetch, {
    preconnect: fetch.preconnect,
  }))
  const signal = new AbortController().signal
  try {
    const owner = 'fresh-guest@example.test'
    expect(await searchVoiceGuides(owner, 'oven', signal)).toEqual({
      matches: [], pending: [], sampleGuides: [{ id: 'oven', title: 'Oven dial' }],
    })
    expect(await searchVoiceGuides(owner, 'oven', signal, 'oven')).toEqual({
      matches: [{ guide: 'Oven dial', file: 'Sample guide', passage: 'OFF is at the top.' }], pending: [],
    })
    guides = [{ id: 'oven', title: 'Oven dial', revision: 'edited' }]
    expect(await searchVoiceGuides(owner, 'oven', signal, 'oven')).toEqual({ matches: [], pending: ['Oven dial'] })
    guides = []
    expect(await searchVoiceGuides(owner, 'oven', signal, 'oven')).toEqual({ matches: [], pending: [] })
  } finally {
    fetchMock.mockRestore()
    if (previous === undefined) delete process.env.CARELY_AGENT_SECRET
    else process.env.CARELY_AGENT_SECRET = previous
  }
})

test('a failed guide update is excluded until the saved version is indexed, and deletion removes its files', async () => {
  const previous = { key: process.env.OPENAI_API_KEY, secret: process.env.CARELY_AGENT_SECRET }
  process.env.OPENAI_API_KEY = 'test-key'
  process.env.CARELY_AGENT_SECRET = 'test-secret'
  const owner = 'guide-index@example.test'
  const guide = { id: 'washer', title: 'Washer manual', revision: 'one' }
  let active = [guide]
  let failIndexing = false
  let createdFiles = 0
  const deleted: string[] = []
  const fakeFetch = async (...[request, init]: Parameters<typeof fetch>) => {
    const url = new URL(String(request))
    switch (url.pathname) {
      case '/api/guides/agent': return Response.json({ guides: active })
      case '/v1/vector_stores': return Response.json({ id: 'vs_washer' })
      case '/v1/files': return Response.json({ id: `file_${++createdFiles}` })
      case '/v1/vector_stores/vs_washer/files':
        return Response.json({ status: failIndexing ? 'failed' : 'completed' })
      case '/v1/vector_stores/vs_washer/search':
        expect(JSON.parse(String(init?.body)).filters.value).toEqual(['washer:two'])
        return Response.json({ data: ['one', 'two'].map((revision) => ({
          attributes: { guide_version: `washer:${revision}` },
          filename: 'washer.txt',
          content: [{ type: 'text', text: revision }],
        })) })
      default:
        if (init?.method === 'DELETE' && url.pathname.startsWith('/v1/files/')) {
          deleted.push(url.pathname.split('/').at(-1)!)
          return Response.json({ deleted: true })
        }
        throw new Error(`Unexpected request ${url.pathname}`)
    }
  }
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fakeFetch, {
    preconnect: fetch.preconnect,
  }))
  const input = { title: guide.title, note: 'Washer care', instructions: 'Guide', images: [], documents: [], videos: [], audio: [] }
  const signal = new AbortController().signal
  try {
    await indexVoiceGuide(owner, guide, input)
    const updated = { ...guide, revision: 'two' }
    active = [updated]
    failIndexing = true
    await expect(indexVoiceGuide(owner, updated, input)).rejects.toThrow('could not finish indexing')
    expect(await searchVoiceGuides(owner, 'washer', signal)).toEqual({ matches: [], pending: ['Washer manual'] })
    expect(deleted).toEqual(['file_2'])

    failIndexing = false
    await indexVoiceGuide(owner, updated, input)
    expect((await searchVoiceGuides(owner, 'washer', signal, guide.id)).matches.map(({ passage }) => passage)).toEqual(['two'])
    expect(deleted).toEqual(['file_2', 'file_1'])

    active = []
    await removeVoiceGuide(owner, guide.id)
    expect(guideIndexVersions(owner)).toEqual([])
    expect(deleted).toEqual(['file_2', 'file_1', 'file_3'])
  } finally {
    fetchMock.mockRestore()
    if (previous.key === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = previous.key
    if (previous.secret === undefined) delete process.env.CARELY_AGENT_SECRET
    else process.env.CARELY_AGENT_SECRET = previous.secret
  }
})
