import { useEffect, useState } from "react";

/**
 * Whether any of an element is on screen. False for one in a closed dock or
 * behind another tab. Give the first value to the element as its `ref`. True
 * while there is no element, and right after one mounts until it is looked at.
 */
export function useInView<T extends Element>(): [(element: T | null) => void, boolean] {
  const [element, setElement] = useState<T | null>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setInView(entries[entries.length - 1].isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, !element || inView];
}
