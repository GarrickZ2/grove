import type { Task } from "../../../../data/types";
import { OrbitArtifactsPanel } from "../../../../orbit/workspace/artifacts/OrbitArtifactsPanel";
import type { ArtifactPreviewRequest } from "./useArtifactsPanel";

export type { ArtifactPreviewRequest } from "./useArtifactsPanel";

interface ArtifactsTabProps {
  projectId?: string;
  task: Task;
  previewRequest?: ArtifactPreviewRequest | null;
  lastChatIdleAt?: number;
  isChatBusy?: boolean;
}

/** Task Artifacts panel. */
export function ArtifactsTab(props: ArtifactsTabProps) {
  return <OrbitArtifactsPanel {...props} />;
}
