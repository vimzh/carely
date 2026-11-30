import { isAgentAuthorized } from "@/lib/agent-secret";
import { listGuides } from "@/lib/guides-db";
import { guideVersion, isSampleGuideVersion } from "@/lib/guide-version";

export async function POST(request: Request) {
  try {
    if (!isAgentAuthorized(request.headers.get("authorization"))) {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
  } catch {
    return Response.json({ error: "Guide access is not configured." }, { status: 503 });
  }
  const body = await request.json().catch(() => null) as { ownerEmail?: unknown } | null;
  const ownerEmail = typeof body?.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";
  if (!ownerEmail || ownerEmail.length > 320) {
    return Response.json({ error: "A family account is required." }, { status: 400 });
  }
  const guides = listGuides(ownerEmail).map((guide) => {
    const version = guideVersion(guide);
    return isSampleGuideVersion(version) ? { ...version, sampleText: guide.context } : version;
  });
  return Response.json({ guides });
}
