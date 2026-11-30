import { createHash } from "node:crypto";

import { initialGuides, type Guide } from "@/lib/guides";

export function guideVersion(guide: Guide) {
  const revision = createHash("sha256").update(JSON.stringify([
    guide.title,
    guide.note,
    guide.context,
    guide.attachments.map(({ id }) => id).sort(),
  ])).digest("hex");
  return { id: guide.id, title: guide.title, revision };
}

const sampleRevisions = new Map(initialGuides.map((guide) => [guide.id, guideVersion(guide).revision]));

export function isSampleGuideVersion({ id, revision }: ReturnType<typeof guideVersion>) {
  return sampleRevisions.get(id) === revision;
}
