import { OrbitTaskGraph } from "../../../orbit/workspace/graph/OrbitTaskGraph";

interface TaskGraphProps {
  projectId: string;
  taskId: string;
}

export function TaskGraph(props: TaskGraphProps) {
  return <OrbitTaskGraph {...props} />;
}
