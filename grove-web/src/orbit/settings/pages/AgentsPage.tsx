import { AgentWall } from "../../agents/AgentWall";
import type { SettingsPageProps } from "./types";

/** Every agent the user can pick, the ones they can add, and their presets and other agents. */
export function AgentsPage({ settings, headerSlot = null }: SettingsPageProps & { headerSlot?: HTMLElement | null }) {
  return <AgentWall settings={settings} headerSlot={headerSlot} />;
}
