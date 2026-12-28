import { useEffect, useRef } from "react";

/** Bring the selected row into view once, when the item a view was opened for
 *  is in the list. */
export function useScrollToSelected(ready: boolean) {
  const list = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "center" });
  }, [ready]);
  return list;
}
