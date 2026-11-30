import { timingSafeEqual } from 'node:crypto'

import { Hono } from 'hono'
import { getBunServer, upgradeWebSocket, websocket } from 'hono/bun'

import { askCarely } from './agent'
import { normalizeConversationReviewInput, reviewConversation } from './conversation-review'
import { validExotelStreamAuth } from './exotel-calls'
import { createExotelVoiceSocketEvents } from './exotel-voice'
import { guideIndexVersions, indexVoiceGuide, removeVoiceGuide } from './guide-knowledge'
import { OpenAIRequestError, openAIKey } from './openai'
import { VOICE_SAMPLE_RATE } from './openai-realtime'
import { createVoiceSocketEvents } from './voice'
import { createBrowserVoiceSession, takeBrowserVoiceSession } from './session-store'
import { probeGuideVideoDuration } from './video-duration'

const MAX_CONTEXT_BYTES = 10 * 1024 * 1024
const MAX_GUIDE_ATTACHMENTS_BYTES = 40 * 1024 * 1024
const MAX_GUIDE_ATTACHMENT_BYTES = 25 * 1024 * 1024
const MAX_GUIDE_IMAGES_BYTES = 20 * 1024 * 1024
const MAX_GUIDE_VIDEO_BYTES = 20 * 1024 * 1024
const MAX_GUIDE_IMAGES = 5
const GUIDE_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const GUIDE_VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/quicktime', 'video/webm'])
const GUIDE_AUDIO_MIME_TYPES = new Set([
  'audio/aac',
  'audio/aiff',
  'audio/flac',
  'audio/mp3',
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
])
const GUIDE_DOCUMENT_MIME_TYPES = new Set([
  'application/msword',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/markdown',
  'text/plain',
])
const CONTEXT_MIME_ALIASES = new Map([
  ['audio/x-aiff', 'audio/aiff'],
  ['audio/x-wav', 'audio/wav'],
  ['video/x-msvideo', 'video/avi'],
])

export function normalizeContextMimeType(mimeType: string) {
  const normalized = mimeType.split(';', 1)[0]!.trim().toLowerCase()
  return CONTEXT_MIME_ALIASES.get(normalized) ?? normalized
}

function logRequestError(message: string, error: unknown) {
  console.error(message, error instanceof Error ? error.message : String(error))
}

function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value)
}

function isInternalRequest(authorization: string | undefined) {
  const secret = process.env.CARELY_AGENT_SECRET
  if (!secret) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const received = Buffer.from(authorization ?? '')
  return expected.length === received.length && timingSafeEqual(expected, received)
}

function normalizeOwnerEmail(value: unknown) {
  return typeof value === 'string' && value.trim() && value.length <= 320
    ? value.trim().toLowerCase()
    : null
}

export const app = new Hono()

app.get('/', (c) => c.json({ name: 'carely-api' }))
app.get('/health', (c) => c.json({ status: 'ok' }))
app.get('/agent/status', (c) => {
  if (!isInternalRequest(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)
  return c.json({ configured: Boolean(openAIKey()) })
})
app.get('/telephony/exotel/media/:deliveryId?', (c) => {
  if (!process.env.EXOTEL_ACCOUNT_SID || !process.env.EXOTEL_STREAM_SECRET || !process.env.CARELY_AGENT_SECRET || !openAIKey()) {
    return c.json({ error: 'Exotel calling is not configured' }, 503)
  }
  if (!validExotelStreamAuth(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') return c.json({ error: 'A WebSocket connection is required' }, 426)
  const deliveryId = c.req.param('deliveryId')
  if (deliveryId && !/^[a-f0-9-]{36}$/i.test(deliveryId)) return c.json({ error: 'Invalid reminder delivery' }, 400)
  return upgradeWebSocket(c, createExotelVoiceSocketEvents(deliveryId))
})
app.post('/agent/session', async (c) => {
  if (!process.env.CARELY_AGENT_SECRET) {
    return c.json({ error: 'Agent actions are not configured' }, 503)
  }
  if (!isInternalRequest(c.req.header('authorization'))) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const body = await c.req.json().catch(() => null)
  const ownerEmail = body && typeof body === 'object' && 'ownerEmail' in body ? body.ownerEmail : null
  if (typeof ownerEmail !== 'string' || !ownerEmail.trim() || ownerEmail.length > 320) {
    return c.json({ error: 'ownerEmail must identify the signed-in family account' }, 400)
  }
  if (!openAIKey()) return c.json({ error: 'Voice mode needs an OpenAI API key.' }, 503)

  const session = createBrowserVoiceSession(ownerEmail.trim().toLowerCase(), Date.now() + 10 * 60 * 1000)
  return c.json({ sessionId: session.id, inputSampleRate: VOICE_SAMPLE_RATE }, 201)
})
app.get('/context/guide/status', (c) => {
  if (!isInternalRequest(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)
  const ownerEmail = normalizeOwnerEmail(c.req.query('ownerEmail'))
  if (!ownerEmail) return c.json({ error: 'A family account is required' }, 400)
  return c.json({ versions: guideIndexVersions(ownerEmail) })
})

app.post('/context/guide/video', async (c) => {
  if (!isInternalRequest(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)
  const length = Number(c.req.header('content-length'))
  if (length > MAX_GUIDE_VIDEO_BYTES + 16_384) return c.json({ error: 'Guide video must be 20 MB or smaller.' }, 400)
  const form = await c.req.formData().catch(() => null)
  const video = form?.get('video')
  if (!(video instanceof File) || !GUIDE_VIDEO_MIME_TYPES.has(video.type) || video.size > MAX_GUIDE_VIDEO_BYTES) {
    return c.json({ error: 'Choose an MP4, MOV, or WebM video no larger than 20 MB.' }, 400)
  }
  try {
    await probeGuideVideoDuration(video)
    return c.json({ ok: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not read the guide video duration.'
    if (message.includes('is required')) return c.json({ error: 'Video validation is unavailable. FFmpeg must be installed.' }, 503)
    return c.json({ error: message.includes('30 seconds') ? message : 'Could not read the guide video duration.' }, 400)
  }
})

app.post('/context/guide', async (c) => {
  if (!process.env.CARELY_AGENT_SECRET) return c.json({ error: 'Agent actions are not configured' }, 503)
  if (!isInternalRequest(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)
  const form = await c.req.formData().catch(() => null)
  const ownerEmail = normalizeOwnerEmail(form?.get('ownerEmail'))
  const contextKey = form?.get('contextKey')
  const revision = form?.get('revision')
  const title = form?.get('title')
  const note = form?.get('note')
  const text = form?.get('text')
  const cleanContextKey = typeof contextKey === 'string' ? contextKey.trim() : ''
  const cleanTitle = typeof title === 'string' ? title.trim() : ''
  const cleanNote = typeof note === 'string' ? note.trim() : ''
  const cleanText = typeof text === 'string' ? text.trim() : ''
  const images = (form?.getAll('images') ?? []).filter(
    (value): value is File => value instanceof File && value.size > 0,
  )
  const videos = (form?.getAll('videos') ?? []).filter(
    (value): value is File => value instanceof File && value.size > 0,
  )
  const audio = (form?.getAll('audio') ?? []).filter(
    (value): value is File => value instanceof File && value.size > 0,
  )
  const documents = (form?.getAll('documents') ?? []).filter(
    (value): value is File => value instanceof File && value.size > 0,
  )
  const attachments = [...images, ...videos, ...audio, ...documents]

  if (!ownerEmail) {
    return c.json({ error: 'ownerEmail must identify the signed-in family account' }, 400)
  }
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(cleanContextKey)) {
    return c.json({ error: 'contextKey must contain only letters, numbers, underscores, or hyphens' }, 400)
  }
  if (typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) {
    return c.json({ error: 'A valid saved guide version is required' }, 400)
  }
  if (!cleanTitle || cleanTitle.length > 160 || cleanNote.length > 500 || cleanText.length > 20_000) {
    return c.json({ error: 'guide text is invalid or too long' }, 400)
  }
  if (attachments.some((attachment) => attachment.size > MAX_GUIDE_ATTACHMENT_BYTES)) {
    return c.json({ error: 'guide files must be 25 MB each or smaller' }, 400)
  }
  if (attachments.reduce((sum, attachment) => sum + attachment.size, 0) > MAX_GUIDE_ATTACHMENTS_BYTES) {
    return c.json({ error: 'guide files must total 40 MB or less' }, 400)
  }
  if (images.some((image) => image.size > MAX_CONTEXT_BYTES) || images.reduce((sum, image) => sum + image.size, 0) > MAX_GUIDE_IMAGES_BYTES) {
    return c.json({ error: 'guide images must be 10 MB each and 20 MB total or smaller' }, 400)
  }
  if (images.length > MAX_GUIDE_IMAGES) {
    return c.json({ error: 'add no more than five guide images' }, 400)
  }
  if (images.some((image) => !GUIDE_IMAGE_MIME_TYPES.has(image.type))) {
    return c.json({ error: 'guide images must be JPEG, PNG, or WebP files' }, 400)
  }
  if (videos.length > 1) {
    return c.json({ error: 'add only one guide video' }, 400)
  }
  if (videos.some((video) => video.size > MAX_GUIDE_VIDEO_BYTES)) {
    return c.json({ error: 'guide video must be 20 MB or smaller' }, 400)
  }
  if (videos.some((video) => !GUIDE_VIDEO_MIME_TYPES.has(video.type))) {
    return c.json({ error: 'guide video must be an MP4, MOV, or WebM file' }, 400)
  }
  if (audio.some((item) => !GUIDE_AUDIO_MIME_TYPES.has(normalizeContextMimeType(item.type)))) {
    return c.json({ error: 'guide audio must be a supported audio file' }, 400)
  }
  if (documents.some((document) => !GUIDE_DOCUMENT_MIME_TYPES.has(normalizeContextMimeType(document.type)))) {
    return c.json({ error: 'guide documents must be PDF, DOC, DOCX, TXT, or Markdown files' }, 400)
  }

  if (!openAIKey()) return c.json({ error: 'Set OPENAI_API_KEY to index this guide.' }, 503)

  // Keep this upload open for the guide's 180-second indexing budget.
  if (c.env) getBunServer<Bun.Server<unknown>>(c)?.timeout(c.req.raw, 200)

  try {
    await Promise.all(videos.map(probeGuideVideoDuration))
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not read the guide video duration'
    const status = message.includes('is required') ? 502 : 400
    return c.json({ error: message }, status)
  }

  try {
    const input = {
      title: cleanTitle,
      note: cleanNote,
      instructions: cleanText,
      audio: audio.map((item) => ({
        content: item,
        mimeType: normalizeContextMimeType(item.type),
        name: item.name,
      })),
      documents: documents.map((document) => ({
        content: document,
        mimeType: normalizeContextMimeType(document.type),
        name: document.name,
      })),
      images: images.map((image) => ({ content: image, mimeType: image.type, name: image.name })),
      videos: videos.map((video) => ({ content: video, mimeType: video.type, name: video.name })),
    }
    await indexVoiceGuide(ownerEmail, { id: cleanContextKey, title: cleanTitle, revision }, input)
    return c.json({ indexed: true }, 201)
  } catch (error) {
    logRequestError('Could not save multimodal guide context', error)
    return c.json({ error: 'Could not index this guide. Try again.' }, 502)
  }
})
app.delete('/context/guide/:contextKey', async (c) => {
  if (!process.env.CARELY_AGENT_SECRET) return c.json({ error: 'Agent actions are not configured' }, 503)
  if (!isInternalRequest(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)
  const contextKey = c.req.param('contextKey')
  const ownerEmail = normalizeOwnerEmail(c.req.query('ownerEmail'))
  if (!ownerEmail) return c.json({ error: 'ownerEmail must identify the signed-in family account' }, 400)
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(contextKey)) {
    return c.json({ error: 'contextKey must contain only letters, numbers, underscores, or hyphens' }, 400)
  }

  try {
    await removeVoiceGuide(ownerEmail, contextKey)
    return c.body(null, 204)
  } catch (error) {
    logRequestError('Could not delete guide context', error)
    return c.json({ error: 'Could not delete guide context' }, 502)
  }
})
app.post('/agent/message', async (c) => {
  if (!process.env.CARELY_AGENT_SECRET) return c.json({ error: 'Agent actions are not configured' }, 503)
  if (!isInternalRequest(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)

  const body = await c.req.json().catch(() => null)
  const message = body && typeof body === 'object' && 'message' in body ? body.message : null
  const sessionId = body && typeof body === 'object' && 'sessionId' in body ? body.sessionId : null
  const ownerEmail = body && typeof body === 'object' && 'ownerEmail' in body ? body.ownerEmail : null
  const transcript = body && typeof body === 'object' && 'transcript' in body ? body.transcript : null
  const guides = body && typeof body === 'object' && 'guides' in body ? body.guides : null

  if (typeof message !== 'string' || !message.trim() || message.length > 4000) {
    return c.json({ error: 'message must be a non-empty string of at most 4000 characters' }, 400)
  }
  if (sessionId !== null && !isValidSessionId(sessionId)) {
    return c.json({ error: 'sessionId must contain only letters, numbers, underscores, or hyphens' }, 400)
  }
  if (ownerEmail !== null && (typeof ownerEmail !== 'string' || !ownerEmail.trim() || ownerEmail.length > 320)) {
    return c.json({ error: 'ownerEmail must identify the signed-in family account' }, 400)
  }
  if (ownerEmail === null) return c.json({ error: 'ownerEmail must identify the signed-in family account' }, 400)
  if (guides !== null && ownerEmail === null) {
    return c.json({ error: 'saved guides require an authenticated family account' }, 400)
  }
  const providedGuides = guides === null ? [] : Array.isArray(guides) && guides.length <= 8
    ? guides.flatMap((guide) => {
        if (!guide || typeof guide !== 'object') return []
        const { title, record } = guide as Record<string, unknown>
        return typeof title === 'string' && title.trim() && title.length <= 160
          && typeof record === 'string' && record.trim() && record.length <= 4_000
          ? [{ title: title.trim(), record: record.trim() }]
          : []
      })
    : []
  if (guides !== null && (
    providedGuides.length !== (Array.isArray(guides) ? guides.length : -1)
    || providedGuides.reduce((total, guide) => total + guide.record.length, 0) > 16_000
  )) {
    return c.json({ error: 'guides must contain at most eight bounded saved guide records' }, 400)
  }
  const normalizedTranscript = transcript === null
    ? null
    : normalizeConversationReviewInput({ transcript, sources: [], actions: [] })
  if (transcript !== null && (
    !normalizedTranscript
    || normalizedTranscript.transcript.length >= 100
    || normalizedTranscript.transcript.at(-1)?.role !== 'user'
    || normalizedTranscript.transcript.at(-1)?.text !== message.trim()
  )) {
    return c.json({ error: 'transcript must end with the current user message and contain fewer than 100 entries' }, 400)
  }

  try {
    const result = await askCarely(
      message.trim(),
      ownerEmail?.trim().toLowerCase(),
      providedGuides,
      normalizedTranscript?.transcript.slice(0, -1) ?? [],
    )
    if (!openAIKey()) return c.json({ ...result, review: null, reviewStatus: 'failed' as const })
    try {
      const review = await reviewConversation({
        transcript: [
          ...(normalizedTranscript?.transcript ?? [{ role: 'user' as const, text: message.trim() }]),
          { role: 'assistant', text: result.response },
        ],
        sources: result.sources,
        actions: result.actions,
      })
      return c.json({ ...result, review, reviewStatus: 'complete' as const })
    } catch (error) {
      logRequestError('Could not review Carely conversation', error)
      return c.json({ ...result, review: null, reviewStatus: 'failed' as const })
    }
  } catch (error) {
    if (!openAIKey()) return c.json({ error: 'Set OPENAI_API_KEY to use text chat.' }, 503)
    logRequestError('Carely agent request failed', error)
    if (error instanceof OpenAIRequestError && error.status === 429) {
      return c.json({ error: 'OpenAI quota or rate limit reached. Check your OpenAI project limits.' }, 429)
    }
    if (error instanceof OpenAIRequestError && (error.status === 401 || error.status === 403)) {
      return c.json({ error: 'OpenAI rejected the API key or denied access to the model.' }, 502)
    }
    return c.json({ error: 'Carely agent request failed' }, 502)
  }
})
app.post('/agent/review', async (c) => {
  if (!process.env.CARELY_AGENT_SECRET) return c.json({ error: 'Agent actions are not configured' }, 503)
  if (!isInternalRequest(c.req.header('authorization'))) return c.json({ error: 'Unauthorized' }, 401)
  const input = normalizeConversationReviewInput(await c.req.json().catch(() => null))
  if (!input) return c.json({ error: 'conversation transcript is invalid' }, 400)

  if (!openAIKey()) return c.json({ review: null, reviewStatus: 'failed' as const })

  try {
    return c.json({ review: await reviewConversation(input), reviewStatus: 'complete' as const })
  } catch (error) {
    logRequestError('Could not review Carely conversation', error)
    return c.json({ review: null, reviewStatus: 'failed' as const })
  }
})
app.get('/agent/voice', async (c) => {
  const sessionId = c.req.query('sessionId')
  const origin = c.req.header('origin')
  const allowedOrigin = process.env.CARELY_WEB_ORIGIN ?? 'http://localhost:3004'

  if (!isValidSessionId(sessionId)) {
    return c.json({ error: 'sessionId must contain only letters, numbers, underscores, or hyphens' }, 400)
  }
  if (origin && origin !== allowedOrigin) {
    return c.json({ error: 'origin is not allowed' }, 403)
  }
  if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'A WebSocket connection is required' }, 426)
  }
  const session = takeBrowserVoiceSession(sessionId)
  if (!session) return c.json({ error: 'voice session is invalid, expired, or already used' }, 401)
  return upgradeWebSocket(c, createVoiceSocketEvents(session.ownerEmail))
})

export default {
  port: Number(process.env.PORT ?? 3001),
  idleTimeout: 120,
  fetch: app.fetch,
  websocket,
}
