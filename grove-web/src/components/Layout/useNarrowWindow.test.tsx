import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useNarrowWindow } from "./useNarrowWindow";

const Probe = () => <>{useNarrowWindow() ? "narrow" : "wide"}</>;
const resize = (width: number) => act(() => {
  vi.stubGlobal("innerWidth", width);
  window.dispatchEvent(new Event("resize"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.style.removeProperty("--orbit-sidebar-width");
});

it("is narrow once the sidebar leaves the page too little room, whatever the sidebar's width", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.documentElement.style.setProperty("--orbit-sidebar-width", "256px");
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<Probe />));
  resize(736);
  expect(container.textContent).toBe("wide");
  resize(735);
  expect(container.textContent).toBe("narrow");
  resize(850);
  expect(container.textContent).toBe("wide");
  document.documentElement.style.setProperty("--orbit-sidebar-width", "400px");
  resize(849);
  expect(container.textContent).toBe("narrow");
  // Not laid out yet.
  resize(0);
  expect(container.textContent).toBe("wide");
  act(() => root.unmount());
});
