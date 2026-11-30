// Persists single-use browser voice credentials across API restarts.
import { database } from './database'

database.exec(`
  CREATE TABLE IF NOT EXISTS agent_sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    owner_email TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
`)

export function createBrowserVoiceSession(ownerEmail: string, expiresAt: number) {
  const now = Date.now()
  const session = { id: crypto.randomUUID(), ownerEmail, expiresAt }
  database.prepare('DELETE FROM agent_sessions WHERE expires_at <= ?').run(now)
  database.prepare(`
    INSERT INTO agent_sessions (id, kind, owner_email, expires_at, created_at)
    VALUES (?, 'browser_voice', ?, ?, ?)
  `).run(session.id, ownerEmail, expiresAt, new Date(now).toISOString())
  return session
}

export function takeBrowserVoiceSession(sessionId: string) {
  return database.prepare(`
    DELETE FROM agent_sessions
    WHERE id = ? AND kind = 'browser_voice' AND expires_at > ?
    RETURNING id, owner_email AS ownerEmail, expires_at AS expiresAt
  `).get(sessionId, Date.now()) as ReturnType<typeof createBrowserVoiceSession> | null
}
