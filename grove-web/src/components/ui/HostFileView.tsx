import { useEffect, useState } from "react";
import { apiClient } from "../../api/client";
import { hostFileUrl, openHostFile } from "../../api/hostFiles";
import { hostFileActionsAvailable } from "../../orbit/studio/studioView";
import { FilePreviewDrawer, downloadViaIframe, getPreviewType } from "./filePreview";

interface TextRead {
  /** Which read this answers: the path and the refresh count. */
  key: string;
  content: string;
  error: string | null;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * A file anywhere on the Grove host, read-only: the task's File panel and the
 * Buddy side panel show a file link's target with it. Its own header carries
 * the name, path, actions and close.
 */
export function HostFileView({ path, onClose }: { path: string; onClose: () => void }) {
  const url = hostFileUrl(path);
  const kind = getPreviewType(baseName(path));
  const isText = kind !== "image" && kind !== "binary";
  const [refreshes, setRefreshes] = useState(0);
  const [read, setRead] = useState<TextRead | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const readKey = `${path}\n${refreshes}`;

  useEffect(() => {
    if (!isText) return;
    let cancelled = false;
    apiClient.getBlob(url)
      .then((blob) => blob.text())
      .then(
        (content) => { if (!cancelled) setRead({ key: readKey, content, error: null }); },
        (cause) => { if (!cancelled) setRead({ key: readKey, content: "", error: (cause as { message?: string })?.message ?? "Could not read the file" }); },
      );
    return () => { cancelled = true; };
  }, [isText, url, readKey]);

  const current = read?.key === readKey ? read : null;
  const content = kind === "image" ? url : current?.content ?? "";
  return (
    <div className="relative h-full w-full min-h-0 overflow-hidden">
      <FilePreviewDrawer
        fill
        fileName={baseName(path)}
        filePath={path}
        content={content}
        downloadUrl={kind === "binary" ? url : undefined}
        loading={isText && !current}
        error={current?.error ?? openError}
        unpreviewable={!!current?.error}
        onClose={onClose}
        onRefresh={() => setRefreshes((count) => count + 1)}
        onDownload={() => downloadViaIframe(`${url}&disposition=attachment`, baseName(path))}
        onOpenFile={hostFileActionsAvailable() ? () => void openHostFile(path).catch((cause) => setOpenError(cause?.message ?? "Could not open the file")) : undefined}
        location={{ projectId: "", root: { kind: "host" }, path }}
      />
    </div>
  );
}
