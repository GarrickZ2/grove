import { useSyncExternalStore } from "react";
import { SIDEBAR_DEFAULT_WIDTH } from "./SidebarResizer";

/** The least the page keeps beside the sidebar. */
const PAGE_MIN_WIDTH = 480;

const subscribe = (listener: () => void) => {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
};

/** The window has no room for the sidebar beside the page. */
const isNarrow = () => {
  const sidebar = parseInt(document.documentElement.style.getPropertyValue("--orbit-sidebar-width"), 10) || SIDEBAR_DEFAULT_WIDTH;
  // A window may have no size yet while it opens.
  return window.innerWidth > 0 && window.innerWidth < sidebar + PAGE_MIN_WIDTH;
};

export const useNarrowWindow = () => useSyncExternalStore(subscribe, isNarrow);
