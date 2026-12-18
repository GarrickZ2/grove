import { useMemo } from "react";

/** Split text into two halves for middle truncation.
 *  When the container overflows, the first half gets "..." while the second half stays visible.
 *  e.g. `open_solution_video_sync` → `open_solu...video_sync` */
export function MiddleTruncatedText({ text, className }: { text: string; className?: string }) {
  const { firstHalf, secondHalf } = useMemo(() => {
    if (text.length <= 8) return { firstHalf: text, secondHalf: "" };

    const mid = Math.ceil(text.length * 0.5);
    const range = Math.ceil(text.length * 0.2);
    const separators = new Set(["_", "-", "/", ".", " "]);

    let best = mid;
    let bestDist = range + 1;

    for (let i = Math.max(1, mid - range); i <= Math.min(text.length - 2, mid + range); i++) {
      if (separators.has(text[i])) {
        const splitAt = i + 1; // split right after the separator
        const dist = Math.abs(splitAt - mid);
        if (dist < bestDist) {
          bestDist = dist;
          best = splitAt;
        }
      }
    }

    return { firstHalf: text.slice(0, best), secondHalf: text.slice(best) };
  }, [text]);

  if (!secondHalf) {
    return <span className={`truncate ${className ?? ""}`}>{text}</span>;
  }

  return (
    <span className={`flex overflow-hidden min-w-0 ${className ?? ""}`} title={text}>
      <span className="truncate">{firstHalf}</span>
      <span className="flex-shrink-0">{secondHalf}</span>
    </span>
  );
}
