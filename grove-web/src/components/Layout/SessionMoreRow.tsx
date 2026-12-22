interface SessionMoreRowProps {
  /** Rows not shown yet. */
  hidden: number;
  /** More rows are open than the list starts with. */
  extended: boolean;
  nested?: boolean;
  /** What there is more of, when it is not Sessions. */
  label?: string;
  onMore: () => void;
  onLess: () => void;
}

/** The last row of a cut Session list: opens the next few, or goes back to the first ones. */
export function SessionMoreRow({ hidden, extended, nested = false, label = "Show more", onMore, onLess }: SessionMoreRowProps) {
  if (hidden <= 0 && !extended) return null;
  return (
    <div className={`orbit-session-more${nested ? " is-nested" : ""}`}>
      {hidden > 0 && <button type="button" onClick={onMore}>{label}</button>}
      {extended && <button type="button" onClick={onLess}>Show less</button>}
    </div>
  );
}
