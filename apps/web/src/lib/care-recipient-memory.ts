// Refreshes the optional text-agent index from saved care profiles.
import { requireAgentSecret } from "@/lib/agent-secret";
import { careRecipientMemoryHash } from "@/lib/care-recipient-memory-hash";
import {
  getCareRecipient,
  listCareRecipientsNeedingMemorySync,
  markCareRecipientMemorySynced,
} from "@/lib/contacts-db";

const apiUrl = (process.env.CARELY_API_URL ?? "http://localhost:3001").replace(/\/$/, "");
const pending = new Map<string, Promise<void>>();

export async function syncCareRecipientMemory(ownerEmail: string, recipientId: string) {
  const key = JSON.stringify([ownerEmail, recipientId]);
  const job = (pending.get(key) ?? Promise.resolve()).then(async () => {
    const recipient = getCareRecipient(ownerEmail, recipientId);
    if (!recipient) return;
    const { id, name, relationship, address, latitude, longitude, likes, dislikes, instructions } = recipient;
    const response = await fetch(`${apiUrl}/context/recipient`, {
      method: "POST",
      headers: { authorization: `Bearer ${requireAgentSecret()}`, "content-type": "application/json" },
      body: JSON.stringify({ ownerEmail, recipientId: id, name, relationship, address, latitude, longitude, likes, dislikes, instructions }),
      signal: AbortSignal.timeout(65_000),
    });
    if (!response.ok) throw new Error(`Carely API returned ${response.status}.`);
    const result = await response.json() as { indexed?: boolean };
    if (result.indexed === true) markCareRecipientMemorySynced(ownerEmail, recipientId, careRecipientMemoryHash(recipient));
  }).catch((error: unknown) => {
    console.warn("Care profile saved. Optional text memory update failed.", error instanceof Error ? error.message : "Unknown error.");
  });
  pending.set(key, job);
  try {
    await job;
  } finally {
    if (pending.get(key) === job) pending.delete(key);
  }
}

export async function syncPendingCareRecipientMemory(ownerEmail: string) {
  for (const recipient of listCareRecipientsNeedingMemorySync(ownerEmail)) {
    await syncCareRecipientMemory(ownerEmail, recipient.id);
  }
}
