import { useEffect, useMemo, useRef, type ComponentProps } from "react";
import { useProject } from "../../../context";
import type { LinkedReviewProject } from "../../../hooks/useLinkedReviewProjects";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { useProjectLinker } from "./useProjectLinker";
import { useProjectTarget, type ProjectTarget } from "./useProjectTarget";
import { TaskEditor } from "./TaskEditor";

/**
 * The Editor panel: the task's own files, or those of a Project it links. A
 * linked Project shows its Local Task, the same files as its own page, so
 * saving there writes to that Project's folder. Each Project mounts its own
 * editor, and TaskEditor saves unsaved edits on unmount.
 */
export function LinkedTaskEditor({ linkedProjects, ...editor }: ComponentProps<typeof TaskEditor> & {
  linkedProjects?: LinkedReviewProject[];
}) {
  const { projectId, taskId } = editor;
  const { projects } = useProject();
  const ownName = projects.find((p) => p.id === projectId)?.name ?? "This task";
  const targets = useMemo<ProjectTarget[]>(() => [
    { projectId, taskId, name: ownName, linked: false },
    ...(linkedProjects ?? []).map((p) => ({ ...p, linked: true })),
  ], [projectId, taskId, ownName, linkedProjects]);
  const { active, select } = useProjectTarget(`grove:editor-target:${projectId}:${taskId}`, targets);
  const linker = useProjectLinker(projectId, taskId, select);
  // A file link from the chat can name a linked Project: switch to it.
  const { openRequest } = editor;
  const requestProject = openRequest ? openRequest.target?.projectId ?? projectId : null;
  const handledRef = useRef<number | null>(null);
  useEffect(() => {
    if (!openRequest || !requestProject || handledRef.current === openRequest.seq) return;
    handledRef.current = openRequest.seq;
    if (targets.some((t) => t.projectId === requestProject)) select(requestProject);
  }, [openRequest, requestProject, targets, select]);
  return (
    <TaskEditor
      {...editor}
      key={`${active.projectId}:${active.taskId}`}
      projectId={active.projectId}
      taskId={active.taskId}
      openRequest={requestProject === active.projectId ? openRequest : null}
      treeTitle={targets.length > 1 ? (
        <ProjectSwitcher targets={targets} active={active} onSelect={select} verb="Editing" portal linker={linker} />
      ) : undefined}
    />
  );
}
