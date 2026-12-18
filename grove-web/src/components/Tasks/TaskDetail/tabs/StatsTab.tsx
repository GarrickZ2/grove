import type { Task } from "../../../../data/types";
import { OrbitInfoPanel } from "../../../../orbit/workspace/panels/OrbitInfoPanel";

interface StatsTabProps {
  projectId: string;
  task: Task;
}

export function StatsTab({ projectId, task }: StatsTabProps) {
  return <OrbitInfoPanel projectId={projectId} task={task} />;
}
