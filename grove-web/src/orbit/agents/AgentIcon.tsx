import { createElement } from "react";
import { agentIconComponent } from "../../utils/agentIcon";

/** The agent's brand icon, the registry's, or a generic mark. */
export function AgentIcon({ id, size = 20 }: { id: string; size?: number }) {
  return createElement(agentIconComponent(id), { size });
}
