// Carely voice and text test surface.
import { AgentPlayground } from "@/components/agent-playground";
import { getAgentAvailability } from "@/lib/agent-availability";

export default async function TryPage() {
  return <AgentPlayground availability={await getAgentAvailability()} />;
}
