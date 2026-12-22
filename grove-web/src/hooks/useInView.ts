import { useEffect, useState, type RefObject } from "react";

/**
 * Whether any of an element is on screen. False for one in a closed dock or
 * behind another tab. Starts as true, and corrects itself right after mounting.
 */
export function useInView(ref: RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setInView(entries[entries.length - 1].isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return inView;
}
