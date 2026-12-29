import { useState, type ReactNode } from "react";
import { streamableFileUrl } from "../../api/client";
import { useAuthenticatedFileUrl } from "../../hooks/useAuthenticatedFileUrl";
import { fileInfoCategory } from "./filePreviewPolicy";

interface MediaPreviewProps {
  path: string;
  fileName: string;
  /** Shown when this browser can't play the file. */
  fallback: ReactNode;
}

/** Plays a video or audio file with the browser's own controls. */
export function MediaPreview({ path, fileName, fallback }: MediaPreviewProps) {
  // Streamed where the browser may request the file itself, so a long video
  // starts and seeks at once; fetched whole where each request is signed.
  const streamed = streamableFileUrl(path);
  const { url: fetched, error } = useAuthenticatedFileUrl(streamed ? null : path);
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const url = streamed ?? fetched;
  const fail = () => setFailedPath(path);

  if (error || failedPath === path) return fallback;
  if (!url) return null;
  return (
    <div className="flex h-full w-full items-center justify-center p-6" style={{ background: "var(--color-bg-secondary)" }}>
      {fileInfoCategory(fileName) === "audio" ? (
        <audio key={url} src={url} controls preload="metadata" className="w-full max-w-xl" onError={fail} />
      ) : (
        <video
          key={url}
          src={url}
          controls
          playsInline
          preload="metadata"
          className="max-h-full max-w-full rounded-lg"
          onError={fail}
          // An unsupported picture codec can still load as sound alone.
          onLoadedMetadata={(event) => { if (event.currentTarget.videoWidth === 0) fail(); }}
        />
      )}
    </div>
  );
}
