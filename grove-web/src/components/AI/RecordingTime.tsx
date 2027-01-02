/** The last seconds before a recording stops by itself. */
const ENDING_S = 10;

/** Time recorded so far; near the limit, the time that is left. */
export function RecordingTime({ elapsed, limit, className }: { elapsed: number; limit: number; className: string }) {
  const left = Math.max(0, limit - elapsed);
  const ending = limit > 0 && elapsed > 0 && left <= ENDING_S;
  const seconds = ending ? left : elapsed;
  return (
    <span className={className} data-ending={ending || undefined} aria-label={ending ? `${left} seconds left` : undefined} aria-live="off">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}
