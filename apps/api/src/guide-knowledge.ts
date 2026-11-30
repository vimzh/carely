import { database } from './database'
import {
  describeGuideImage, describeGuidePdf, describeGuideVideo, transcribeGuideAudio, type GuideMedia,
} from './guide-media'
import { openAIRequest } from './openai'

export type GuideVersion = { id: string; title: string; revision: string; sampleText?: string }

type GuideInput = {
  title: string
  note: string
  instructions: string
  audio: GuideMedia[]
  documents: GuideMedia[]
  images: GuideMedia[]
  videos: GuideMedia[]
}

type SearchHit = {
  attributes?: { guide_version?: string }
  content?: { type: string; text?: string }[]
  filename?: string
  score?: number
}

database.exec(`
  CREATE TABLE IF NOT EXISTS voice_guide_stores (
    owner_email TEXT PRIMARY KEY,
    store_id TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS voice_guide_versions (
    owner_email TEXT NOT NULL,
    guide_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    PRIMARY KEY (owner_email, guide_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS voice_guide_files (
    owner_email TEXT NOT NULL,
    guide_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    file_id TEXT PRIMARY KEY
  ) STRICT;
`)

const creatingStores = new Map<string, Promise<string>>()
const guideOperations = new Map<string, Promise<void>>()

export function guideIndexVersions(ownerEmail: string) {
  return database.query(`
    SELECT guide_id AS id, revision FROM voice_guide_versions WHERE owner_email = ?
  `).all(ownerEmail) as Pick<GuideVersion, 'id' | 'revision'>[]
}

function getStore(ownerEmail: string) {
  const row = database.query('SELECT store_id FROM voice_guide_stores WHERE owner_email = ?').get(ownerEmail) as { store_id: string } | null
  return row?.store_id
}

function ensureStore(ownerEmail: string) {
  const stored = getStore(ownerEmail)
  if (stored) return Promise.resolve(stored)
  const creating = creatingStores.get(ownerEmail)
  if (creating) return creating
  const operation = openAIRequest<{ id: string }>('/vector_stores', {
    body: { name: 'Carely family guides' },
  }).then(({ id }) => {
    database.query('INSERT INTO voice_guide_stores VALUES (?, ?)').run(ownerEmail, id)
    return id
  }).finally(() => creatingStores.delete(ownerEmail))
  creatingStores.set(ownerEmail, operation)
  return operation
}

function withGuideOperation(ownerEmail: string, id: string, run: () => Promise<void>) {
  const key = `${ownerEmail}\n${id}`
  const previous = guideOperations.get(key)
  const operation = (previous ?? Promise.resolve()).catch(() => undefined).then(run)
  guideOperations.set(key, operation)
  return operation.finally(() => {
    if (guideOperations.get(key) === operation) guideOperations.delete(key)
  })
}

export async function currentGuideVersions(ownerEmail: string, signal?: AbortSignal): Promise<GuideVersion[]> {
  const secret = process.env.CARELY_AGENT_SECRET
  if (!secret) throw new Error('The guide service is not configured')
  const address = process.env.CARELY_WEB_INTERNAL_URL ?? process.env.CARELY_WEB_ORIGIN ?? 'http://localhost:3004'
  const url = new URL('/api/guides/agent', address)
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ownerEmail }),
    signal: AbortSignal.any([AbortSignal.timeout(4_000), ...(signal ? [signal] : [])]),
  })
  if (!response.ok) throw new Error('Could not load the family guide list')
  const body = await response.json() as { guides?: GuideVersion[] }
  return body.guides ?? []
}

function textFile(text: string, name: string) {
  return new File([text], name, { type: 'text/plain' })
}

async function guideFiles(input: GuideInput, signal: AbortSignal) {
  const written = [input.title, input.note, input.instructions].filter(Boolean).join('\n\n')
  const files = [textFile(written, `${input.title}.txt`)]
  for (const document of input.documents) {
    files.push(new File([document.content], document.name, { type: document.mimeType }))
    if (document.mimeType === 'application/pdf') {
      const visual = await describeGuidePdf(document, signal)
      if (visual !== 'NO_VISUAL_CONTEXT') files.push(textFile(visual, `${document.name} visual notes.txt`))
    }
  }
  for (const image of input.images) {
    files.push(textFile(await describeGuideImage(image, written, signal), `${image.name} visual notes.txt`))
  }
  for (const clip of input.videos) {
    files.push(textFile(await describeGuideVideo(clip, written, signal), `${clip.name} walkthrough.txt`))
  }
  for (const audio of input.audio) {
    files.push(textFile(await transcribeGuideAudio(audio, signal), `${audio.name} transcript.txt`))
  }
  return files
}

async function attachFile(ownerEmail: string, store: string, version: GuideVersion, file: File, signal: AbortSignal) {
  const form = new FormData()
  form.set('purpose', 'assistants')
  form.set('file', file)
  const { id } = await openAIRequest<{ id: string }>('/files', { body: form, signal, timeoutMs: 60_000 })
  database.query('INSERT INTO voice_guide_files VALUES (?, ?, ?, ?)').run(ownerEmail, version.id, version.revision, id)
  const collection = `/vector_stores/${encodeURIComponent(store)}/files`
  let index = await openAIRequest<{ status: string }>(collection, {
    body: { file_id: id, attributes: { guide_version: versionKey(version) } },
    signal,
  })
  for (let attempt = 0; index.status === 'in_progress' && attempt < 45; attempt += 1) {
    await Bun.sleep(1000)
    signal.throwIfAborted()
    index = await openAIRequest(`${collection}/${encodeURIComponent(id)}`, { signal })
  }
  if (index.status !== 'completed') throw new Error(`OpenAI could not finish indexing ${file.name}`)
}

async function removeStoredFiles(ownerEmail: string, id: string, keepRevision?: string) {
  const files = database.query(`
    SELECT file_id FROM voice_guide_files
    WHERE owner_email = ? AND guide_id = ? AND (? IS NULL OR revision <> ?)
  `).all(ownerEmail, id, keepRevision ?? null, keepRevision ?? null) as { file_id: string }[]
  for (const { file_id } of files) {
    try {
      await openAIRequest(`/files/${encodeURIComponent(file_id)}`, { method: 'DELETE', timeoutMs: 10_000 })
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('HTTP 404')) {
        console.error('Could not remove an inactive voice guide file', error instanceof Error ? error.message : String(error))
        continue
      }
    }
    database.query('DELETE FROM voice_guide_files WHERE file_id = ?').run(file_id)
  }
}

export function indexVoiceGuide(ownerEmail: string, version: GuideVersion, input: GuideInput) {
  return withGuideOperation(ownerEmail, version.id, async () => {
    const active = () => currentGuideVersions(ownerEmail).then((guides) =>
      guides.some((guide) => guide.id === version.id && guide.revision === version.revision),
    )
    if (!await active()) throw new Error('The guide changed before it could be indexed. Try again.')
    const previous = guideIndexVersions(ownerEmail).find(({ id }) => id === version.id)?.revision
    if (previous === version.revision) {
      await removeStoredFiles(ownerEmail, version.id, previous)
      return
    }

    const signal = AbortSignal.timeout(180_000)
    try {
      await removeStoredFiles(ownerEmail, version.id, previous)
      const files = await guideFiles(input, signal)
      const store = await ensureStore(ownerEmail)
      for (const file of files) await attachFile(ownerEmail, store, version, file, signal)
      if (!await active()) throw new Error('The guide changed while it was being indexed. Try again.')
      database.query(`
        INSERT INTO voice_guide_versions VALUES (?, ?, ?)
        ON CONFLICT (owner_email, guide_id) DO UPDATE SET revision = excluded.revision
      `).run(ownerEmail, version.id, version.revision)
    } catch (error) {
      await removeStoredFiles(ownerEmail, version.id, previous)
      throw error
    }
    await removeStoredFiles(ownerEmail, version.id, version.revision)
  })
}

export function removeVoiceGuide(ownerEmail: string, id: string) {
  return withGuideOperation(ownerEmail, id, async () => {
    database.query('DELETE FROM voice_guide_versions WHERE owner_email = ? AND guide_id = ?').run(ownerEmail, id)
    await removeStoredFiles(ownerEmail, id)
  })
}

function versionKey(version: Pick<GuideVersion, 'id' | 'revision'>) {
  return `${version.id}:${version.revision}`
}

export function currentGuideMatches(hits: SearchHit[], guides: GuideVersion[]) {
  const active = new Map(guides.map((guide) => [versionKey(guide), guide]))
  return hits.flatMap((hit) => {
    const guide = active.get(hit.attributes?.guide_version ?? '')
    if (!guide) return []
    const passage = hit.content?.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n').trim()
    if (!passage) return []
    return [{ guide: guide.title, file: hit.filename ?? guide.title, passage: passage.slice(0, 3500) }]
  }).slice(0, 4)
}

export async function searchVoiceGuides(ownerEmail: string, query: string, signal: AbortSignal, guideId?: string) {
  const familyGuides = await currentGuideVersions(ownerEmail, signal)
  const selected = familyGuides.find(({ id }) => id === guideId)
  if (selected?.sampleText) {
    return { matches: [{ guide: selected.title, file: 'Sample guide', passage: selected.sampleText }], pending: [] }
  }
  const guides = selected ? [selected] : familyGuides
  const sampleGuides = guides.filter(({ sampleText }) => sampleText).map(({ id, title }) => ({ id, title }))
  const indexed = new Set(guideIndexVersions(ownerEmail).map(versionKey))
  const privateGuides = guides.filter(({ sampleText }) => !sampleText)
  const ready = privateGuides.filter((guide) => indexed.has(versionKey(guide)))
  const store = getStore(ownerEmail)
  const pending = privateGuides.filter((guide) => !indexed.has(versionKey(guide))).map(({ title }) => title)
  const availability = sampleGuides.length ? { pending, sampleGuides } : { pending }
  if (!store || !ready.length) return { matches: [], ...availability }

  const { data } = await openAIRequest<{ data: SearchHit[] }>(`/vector_stores/${encodeURIComponent(store)}/search`, {
    body: {
      query,
      max_num_results: 6,
      filters: { type: 'in', key: 'guide_version', value: ready.map(versionKey) },
    },
    signal, timeoutMs: 10_000,
  })
  const current = await currentGuideVersions(ownerEmail, signal)
  return { matches: currentGuideMatches(data, selected ? current.filter(({ id }) => id === selected.id) : current), ...availability }
}
