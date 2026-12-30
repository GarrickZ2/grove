import { formatSize } from "../../ui/FileListUtils";
import { useUploadProgress } from "./attachmentUploads";

/** How far a file being sent has got; nothing once it is there. */
export function AttachmentUploadProgress({ messageId, label, size }: { messageId?: string; label: string; size?: number }) {
  const progress = useUploadProgress(messageId, label);
  if (progress === undefined) return null;
  const percent = progress === null ? undefined : Math.round(progress * 100);
  return (
    <div className="mt-1.5">
      <div
        role="progressbar"
        aria-label={`Uploading ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--color-text)_12%,transparent)]"
      >
        <div
          key={percent === undefined ? "waiting" : "going"}
          className={`h-full rounded-full bg-[var(--color-highlight)] ${percent === undefined ? "w-full animate-pulse opacity-50" : "transition-[width] duration-200"}`}
          style={percent === undefined ? undefined : { width: `${percent}%` }}
        />
      </div>
      <div className="mt-1 flex justify-between gap-3 text-[10px] tabular-nums text-[var(--color-text-muted)]">
        <span>{percent === undefined ? "Uploading" : `${percent}%`}</span>
        {percent !== undefined && !!size && <span>{formatSize(progress! * size)} / {formatSize(size)}</span>}
      </div>
    </div>
  );
}
