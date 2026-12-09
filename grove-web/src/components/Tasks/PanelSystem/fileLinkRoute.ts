import { apiClient } from "../../../api/client";
import { resolveHostFile } from "../../../api/hostFiles";
import type { LinkedReviewProject } from "../../../hooks/useLinkedReviewProjects";
import { parseDesignRef, requestOpenDesign } from "../../Studio/DesignPage/designModel";
import { OPEN_SKETCH_EVENT, type OpenSketchDetail } from "../../ui/sketchChipCache";
import { studioArtifactResolves } from "../TaskInfoPanel/tabs/artifactsModel";

/** A Project's task a panel can show: this task, or a linked Project's. */
export interface FileTarget {
  projectId: string;
  taskId: string;
}

/** Where a file link in a task's chat opens. `handled` means it already did,
 *  in the Design or Sketch panel (through their open events). `file` is a file
 *  outside Grove: the File panel shows it read-only (FILE_PANEL). */
export type FileLinkRoute =
  | { kind: "missing" }
  | { kind: "handled" }
  | { kind: "artifacts"; file: string }
  | { kind: "review"; file: string; target: FileTarget | null }
  | { kind: "editor"; file: string; target: FileTarget | null }
  | { kind: "file"; path: string };

interface RouteContext {
  projectId: string;
  taskId: string;
  isStudio: boolean;
  linkedProjects: LinkedReviewProject[];
}

/** Whether this task's file server reaches the path (relative to the task). */
async function inTask(projectId: string, taskId: string, filePath: string): Promise<boolean> {
  try {
    await apiClient.head(`/api/v1/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/file/raw?path=${encodeURIComponent(filePath)}`);
    return true;
  } catch (error) {
    const status = (error as { status?: number })?.status;
    // 4xx: not reachable from this task. 5xx or no answer: a flake; open the
    // panel and let it show its own error rather than refuse the click.
    return !(status !== undefined && status >= 400 && status < 500);
  }
}

/** A file of this Studio task: Design and Sketch first, then Artifacts, then Editor. */
async function routeInStudioTask(ctx: RouteContext, file: string): Promise<FileLinkRoute> {
  const design = /^design\/(.+)$/.exec(file);
  const ref = design ? parseDesignRef(`design://${design[1]}`) : null;
  if (ref?.page) {
    requestOpenDesign({ projectId: ctx.projectId, taskId: ctx.taskId, design: ref.design, page: ref.page });
    return { kind: "handled" };
  }
  const sketch = /^sketch\/([^/]+)\/scene\.excalidraw$/.exec(file);
  if (sketch) {
    window.dispatchEvent(new CustomEvent<OpenSketchDetail>(OPEN_SKETCH_EVENT, {
      detail: { projectId: ctx.projectId, taskId: ctx.taskId, sketchId: sketch[1] },
    }));
    return { kind: "handled" };
  }
  if (await studioArtifactResolves(ctx.projectId, ctx.taskId, file)) return { kind: "artifacts", file };
  return { kind: "editor", file, target: null };
}

/**
 * Decide where a file link opens. A file of this task goes to its own panel
 * (Studio: Design, Sketch, Artifacts, else Editor; code: Code Review). A file
 * of a linked Project opens in Code Review switched to that Project. Anything
 * else on the host opens read-only in the File panel.
 */
export async function routeFileLink(ctx: RouteContext, filePath: string): Promise<FileLinkRoute> {
  if (await inTask(ctx.projectId, ctx.taskId, filePath)) {
    // A Studio link through a linked folder stays in Artifacts even though its
    // real path is elsewhere, so this task's own view is asked first.
    return ctx.isStudio ? routeInStudioTask(ctx, filePath) : { kind: "review", file: filePath, target: null };
  }

  const resolved = await resolveHostFile(filePath, { projectId: ctx.projectId, taskId: ctx.taskId }).catch(() => null);
  if (!resolved || resolved.is_dir) return { kind: "missing" };
  const owner = resolved.owner;
  if (owner && owner.project_id === ctx.projectId && owner.task_id === ctx.taskId) {
    return ctx.isStudio ? routeInStudioTask(ctx, owner.path) : { kind: "review", file: owner.path, target: null };
  }
  const linked = owner && ctx.linkedProjects.find((p) => p.projectId === owner.project_id && p.taskId === owner.task_id);
  if (owner && linked) {
    return { kind: "review", file: owner.path, target: { projectId: linked.projectId, taskId: linked.taskId } };
  }
  return { kind: "file", path: resolved.path };
}
