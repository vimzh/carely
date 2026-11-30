import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import { GuideDetail } from "@/components/guide-detail";
import { getAgentAvailability } from "@/lib/agent-availability";
import { getGuide } from "@/lib/guides-db";
import { isGuideReadyForVoice } from "../actions";

export default async function GuidePage({
  params,
}: {
  params: Promise<{ guideId: string }>;
}) {
  const session = await auth();
  const ownerEmail = session?.user?.email?.trim().toLowerCase();
  if (!ownerEmail) redirect("/");

  const { guideId } = await params;
  const guide = getGuide(ownerEmail, guideId);
  if (!guide) notFound();

  const [readyForVoice, availability] = await Promise.all([
    isGuideReadyForVoice(guideId),
    getAgentAvailability(),
  ]);
  return <GuideDetail guide={guide} readyForVoice={readyForVoice} availability={availability} />;
}
