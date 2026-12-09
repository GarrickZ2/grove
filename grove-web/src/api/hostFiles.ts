import { apiClient } from "./client";

/** The Grove task a host file lives in. */
export interface HostFileOwner {
  project_id: string;
  project_name: string;
  project_type: "repo" | "studio";
  task_id: string;
  /** Path inside the task, `/`-separated. */
  path: string;
}

export interface ResolvedHostFile {
  /** Absolute path on the Grove host. */
  path: string;
  is_dir: boolean;
  owner: HostFileOwner | null;
}

/** Where a file link written in a chat points; null when nothing is there. A
 *  relative link is read against the chat's task, its Project and linked
 *  Projects, then against full paths the chat's tool calls used. */
export async function resolveHostFile(
  path: string,
  from?: { projectId: string; taskId?: string },
): Promise<ResolvedHostFile | null> {
  const params = new URLSearchParams({ path });
  if (from?.projectId) params.set("project", from.projectId);
  if (from?.taskId) params.set("task", from.taskId);
  try {
    return await apiClient.get<ResolvedHostFile>(`/api/v1/host-files/resolve?${params}`);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status !== undefined && status >= 400 && status < 500) return null;
    throw error;
  }
}

export function hostFileUrl(path: string): string {
  return `/api/v1/host-files/raw?path=${encodeURIComponent(path)}`;
}

/** Open with the host's default app, or show it in the file manager. */
export async function openHostFile(path: string, action: "app" | "reveal" = "app"): Promise<void> {
  const reveal = action === "reveal" ? "&action=reveal" : "";
  await apiClient.postNoContent(`/api/v1/host-files/open?path=${encodeURIComponent(path)}${reveal}`);
}
