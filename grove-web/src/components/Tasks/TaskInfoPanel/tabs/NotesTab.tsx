import type { Task } from "../../../../data/types";
import { OrbitNotesPanel } from "../../../../orbit/workspace/panels/OrbitNotesPanel";

interface NotesTabProps {
  projectId?: string;
  task: Task;
}

export function NotesTab({ projectId, task }: NotesTabProps) {
  return <OrbitNotesPanel projectId={projectId} task={task} />;
}
