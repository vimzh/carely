"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { getAgentAvailability } from "@/lib/agent-availability";
import { requireAgentSecret } from "@/lib/agent-secret";
import {
  deleteGuideAttachment as removeGuideAttachment,
  deleteGuide as removeGuide,
  getGuide,
  insertGuide,
  listGuideAttachmentUploads,
  updateGuide as patchGuide,
  type GuideAttachmentUpload,
} from "@/lib/guides-db";
import { normalizeGuideMimeType, parseGuideFiles, parseGuideInput, type GuideInput } from "@/lib/guides";
import { guideVersion, isSampleGuideVersion } from "@/lib/guide-version";

const apiUrl = (process.env.CARELY_API_URL ?? "http://localhost:3001").replace(/\/$/, "");

async function ownerEmail() {
  const session = await auth();
  return session?.user?.email?.trim().toLowerCase() ?? null;
}

async function attachmentsFrom(formData: FormData) {
  const files = parseGuideFiles(formData);
  const video = files.find((file) => normalizeGuideMimeType(file.type).startsWith("video/"));
  if (video) {
    const request = new FormData();
    request.set("video", new File([video], video.name, { type: normalizeGuideMimeType(video.type) }));
    const response = await fetch(`${apiUrl}/context/guide/video`, {
      method: "POST",
      headers: { authorization: `Bearer ${requireAgentSecret()}` },
      body: request,
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      throw new Error(body?.error ?? "Could not validate the guide video.");
    }
  }
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      mimeType: normalizeGuideMimeType(file.type),
      size: file.size,
      data: new Uint8Array(await file.arrayBuffer()),
    })),
  );
}

export async function createGuide(formData: FormData) {
  const email = await ownerEmail();
  if (!email) return { ok: false as const, error: "You must be signed in." };

  let guideData: Awaited<ReturnType<typeof guideDataFrom>>;
  try {
    guideData = await guideDataFrom(formData);
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Check the guide details.",
    };
  }

  try {
    const guideId = crypto.randomUUID();
    const guide = insertGuide(email, guideData.input, guideData.attachments, guideId);
    const indexingWarning = await syncSavedGuide(email, guideId);
    revalidatePath("/guides");
    return { ok: true as const, guide, indexingWarning };
  } catch (error) {
    console.error("Could not add guide", error);
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Could not add the guide. Try again.",
    };
  }
}

export async function updateGuide(guideId: string, formData: FormData) {
  const email = await ownerEmail();
  if (!email) return { ok: false as const, error: "You must be signed in." };
  if (!guideId) return { ok: false as const, error: "Guide not found." };

  let guideData: Awaited<ReturnType<typeof guideDataFrom>>;
  try {
    guideData = await guideDataFrom(formData);
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Check the guide details.",
    };
  }

  try {
    if (!getGuide(email, guideId)) return { ok: false as const, error: "Guide not found." };
    const guide = patchGuide(email, guideId, guideData.input, guideData.attachments);
    const indexingWarning = await syncSavedGuide(email, guideId);
    revalidatePath("/guides");
    revalidatePath(`/guides/${guideId}`);
    return { ok: true as const, guide, indexingWarning };
  } catch (error) {
    console.error("Could not update guide", error);
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Could not save the guide. Try again.",
    };
  }
}

export async function deleteGuide(guideId: string) {
  const email = await ownerEmail();
  if (!email) return { ok: false as const, error: "You must be signed in." };
  if (!guideId) return { ok: false as const, error: "Guide not found." };

  try {
    if (!getGuide(email, guideId)) return { ok: false as const, error: "Guide not found." };
    removeGuide(email, guideId);
    await deleteGuideContext(email, guideId).catch((error) => console.error("Could not clean up the guide index", error));
    revalidatePath("/guides");
    revalidatePath(`/guides/${guideId}`);
    return { ok: true as const };
  } catch (error) {
    console.error("Could not delete guide", error);
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Could not delete the guide. Try again.",
    };
  }
}

export async function deleteGuideAttachment(guideId: string, attachmentId: string) {
  const email = await ownerEmail();
  if (!email) return { ok: false as const, error: "You must be signed in." };
  if (!guideId || !attachmentId) return { ok: false as const, error: "Attachment not found." };

  try {
    const guide = getGuide(email, guideId);
    if (!guide) return { ok: false as const, error: "Guide not found." };
    if (!guide.attachments.some((attachment) => attachment.id === attachmentId)) {
      return { ok: false as const, error: "Attachment not found." };
    }

    removeGuideAttachment(email, guideId, attachmentId);
    const indexingWarning = await syncSavedGuide(email, guideId);
    revalidatePath("/guides");
    revalidatePath(`/guides/${guideId}`);
    return { ok: true as const, indexingWarning };
  } catch (error) {
    console.error("Could not delete guide attachment", error);
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Could not delete the attachment. Try again.",
    };
  }
}

async function guideDataFrom(formData: FormData) {
  return {
    input: parseGuideInput(formData),
    attachments: await attachmentsFrom(formData),
  };
}

export async function prepareGuideForVoice(guideId: string) {
  const email = await ownerEmail();
  if (!email) return { ok: false as const, error: "You must be signed in." };
  const error = await syncSavedGuide(email, guideId);
  if (error) return { ok: false as const, error };
  revalidatePath(`/guides/${guideId}`);
  return { ok: true as const };
}

export async function isGuideReadyForVoice(guideId: string) {
  const email = await ownerEmail();
  const guide = email && getGuide(email, guideId);
  if (!email || !guide) return false;
  const current = guideVersion(guide);
  if (isSampleGuideVersion(current)) return true;
  try {
    const url = new URL(`${apiUrl}/context/guide/status`);
    url.searchParams.set("ownerEmail", email);
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${requireAgentSecret()}` },
      signal: AbortSignal.timeout(3500),
      cache: "no-store",
    });
    if (!response.ok) return false;
    const body = await response.json() as { versions?: Array<{ id: string; revision: string }> };
    return body.versions?.some(({ id, revision }) => id === guideId && revision === current.revision) ?? false;
  } catch {
    return false;
  }
}

async function syncSavedGuide(email: string, guideId: string) {
  const guide = getGuide(email, guideId);
  if (!guide) return "Guide not found.";
  const availability = await getAgentAvailability();
  if (availability === "missing-key") return "Preparing a guide for voice needs an OpenAI API key.";
  if (availability === "unavailable") return "Voice indexing is temporarily unavailable.";
  try {
    await syncGuideContext(email, guideId, guideVersion(guide).revision, guide, listGuideAttachmentUploads(email, guideId));
  } catch (error) {
    console.error("Could not prepare guide for voice", error instanceof Error ? error.message : String(error));
    return "Voice indexing could not finish. You can try again from the guide page.";
  }
}

async function syncGuideContext(
  ownerEmail: string,
  guideId: string,
  revision: string,
  input: GuideInput,
  attachments: GuideAttachmentUpload[],
) {
  const form = new FormData();
  form.set("ownerEmail", ownerEmail);
  form.set("contextKey", guideId);
  form.set("revision", revision);
  form.set("title", input.title);
  form.set("note", input.note);
  form.set("text", input.context);
  for (const attachment of attachments) {
    const field = attachment.mimeType.startsWith("image/")
      ? "images"
      : attachment.mimeType.startsWith("video/")
        ? "videos"
        : attachment.mimeType.startsWith("audio/")
          ? "audio"
          : "documents";
    form.append(
      field,
      new Blob([Uint8Array.from(attachment.data)], { type: attachment.mimeType }),
      attachment.name,
    );
  }

  const response = await fetch(`${apiUrl}/context/guide`, {
    method: "POST",
    headers: { authorization: `Bearer ${requireAgentSecret()}` },
    body: form,
    signal: AbortSignal.timeout(190_000),
  });
  if (response.ok) return;
  const body = await response.json().catch(() => null);
  throw new Error(
    body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error
      : `Carely API returned ${response.status}.`,
  );
}

async function deleteGuideContext(ownerEmail: string, guideId: string) {
  const url = new URL(`${apiUrl}/context/guide/${encodeURIComponent(guideId)}`);
  url.searchParams.set("ownerEmail", ownerEmail);
  const response = await fetch(url, {
    method: "DELETE",
    headers: { authorization: `Bearer ${requireAgentSecret()}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Carely API returned ${response.status}.`);
}
