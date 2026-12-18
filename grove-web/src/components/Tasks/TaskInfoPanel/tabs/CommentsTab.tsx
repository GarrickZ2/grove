import type { Task } from "../../../../data/types";
import { OrbitCommentsPanel } from "../../../../orbit/workspace/panels/OrbitCommentsPanel";

interface CommentsTabProps {
  projectId?: string;
  task: Task;
}

export function CommentsTab({ projectId, task }: CommentsTabProps) {
  return <OrbitCommentsPanel projectId={projectId} task={task} />;
}
