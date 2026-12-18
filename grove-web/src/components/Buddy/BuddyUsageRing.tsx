import type { Buddy } from "../../api/buddies";
import { useIsMobile } from "../../hooks";
import { useAgentQuota } from "../../hooks/useAgentQuota";
import { OrbitUsageRing } from "../Tasks/TaskView/composer/OrbitUsageRing";
import type { ContextUsageData } from "../Tasks/TaskView/contextUsage";
import { buddyModel } from "./buddyAgentSelection";

/**
 * The Buddy's context and Agent quota beside its send orb: the same ring as a
 * Session's composer. Quota goes with the model the Buddy's session runs so a
 * quota plugin can answer per model. Refreshes after each turn; not fetched while the Buddy is out of sight.
 */
export function BuddyUsageRing({ buddy, sessionModel, context = null, onCompact, ready, busy, open }: { buddy: Pick<Buddy, "agent" | "model" | "agent_config">;
  /** How full the session's context is; null until the Agent reports it. */
  context?: ContextUsageData | null;
  /** Sends `/compact`; given only when the Agent offers it. */
  onCompact?: () => void;
  /** The model the Buddy's session reports; before it connects, the Buddy's own setting stands in. */
  sessionModel?: string;
  /** The session is connected and its history (with its stored report) loaded. */
  ready: boolean; busy: boolean; open: boolean }) {
  const { isMobile, isTablet } = useIsMobile();
  // Ask once the session has said which model it runs, so a quota plugin is
  // never asked without one; a session that names no model is asked when ready.
  const model = sessionModel || (ready ? buddyModel(buddy) : undefined);
  const { usage, refreshing, refresh } = useAgentQuota(open && (ready || !!sessionModel) ? buddy.agent : null, busy, model);
  return <OrbitUsageRing contextUsage={context} quota={usage} quotaRefreshing={refreshing} onRefreshQuota={refresh} hasCompactCommand={!!onCompact} onCompact={onCompact ?? (() => {})} sheet={isMobile && !isTablet} />;
}
