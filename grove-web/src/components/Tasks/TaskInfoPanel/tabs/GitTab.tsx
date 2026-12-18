import type { Task } from "../../../../data/types";
import { OrbitGitPanel } from "../../../../orbit/workspace/panels/OrbitGitPanel";

interface GitTabProps {
  projectId?: string;
  task: Task;
}

export function GitTab({ projectId, task }: GitTabProps) {
  return <OrbitGitPanel projectId={projectId} task={task} />;
}
