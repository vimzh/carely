import { isAgentAuthorized } from "@/lib/agent-secret";
import { listCareRecipients } from "@/lib/contacts-db";

export async function POST(request: Request) {
  try {
    if (!isAgentAuthorized(request.headers.get("authorization"))) {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
  } catch {
    return Response.json({ error: "Care profile access is not configured." }, { status: 503 });
  }

  const body = await request.json().catch(() => null) as { ownerEmail?: unknown } | null;
  const ownerEmail = typeof body?.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";
  if (!ownerEmail || ownerEmail.length > 320) {
    return Response.json({ error: "A family account is required." }, { status: 400 });
  }

  const profiles = listCareRecipients(ownerEmail).map((profile) => ({
    id: profile.id,
    name: profile.name,
    relationship: profile.relationship,
    address: profile.address,
    latitude: profile.latitude,
    longitude: profile.longitude,
    likes: profile.likes,
    dislikes: profile.dislikes,
    instructions: profile.instructions,
  }));
  return Response.json({ profiles });
}
