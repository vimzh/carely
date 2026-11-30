import { expect, test } from 'bun:test'

process.env.CARELY_API_DATABASE_PATH ??= ':memory:'

test('consumes a browser voice session only once and rejects an expired session', async () => {
  const { createBrowserVoiceSession, takeBrowserVoiceSession } = await import('./session-store')
  const owner = 'family@example.test'
  const expired = createBrowserVoiceSession(owner, Date.now() - 1)
  expect(takeBrowserVoiceSession(expired.id)).toBeNull()
  const active = createBrowserVoiceSession(owner, Date.now() + 60_000)
  expect(takeBrowserVoiceSession(active.id)).toEqual(active)
  expect(takeBrowserVoiceSession(active.id)).toBeNull()
})
