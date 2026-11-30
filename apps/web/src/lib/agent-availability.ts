import { requireAgentSecret } from "@/lib/agent-secret";

export type AgentAvailability = "ready" | "missing-key" | "unavailable";

export async function getAgentAvailability(): Promise<AgentAvailability> {
  const apiUrl = process.env.CARELY_API_URL ?? "http://localhost:3001";
  try {
    const response = await fetch(new URL("/agent/status", apiUrl), {
      headers: { authorization: `Bearer ${requireAgentSecret()}` },
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok) {
      const { configured } = await response.json() as { configured?: unknown };
      if (configured === true) return "ready";
      if (configured === false) return "missing-key";
    }
  } catch {
    // The dashboard remains usable when the assistant cannot be reached.
  }
  return "unavailable";
}
