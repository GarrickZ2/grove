import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const settingsOn = async (touch: boolean) => {
  vi.resetModules();
  vi.doMock("../../hooks/useIsMobile", () => ({ isTouchClient: () => touch }));
  localStorage.setItem("grove:orbit-blitz-settings", JSON.stringify({ view: "board", groupBy: "project", thenBy: "task" }));
  const { useBlitzSettings } = await import("./blitzMode");
  const host = document.createElement("div");
  const root = createRoot(host);
  const Show = () => { const { view, groupBy, thenBy } = useBlitzSettings(); return `${view} ${groupBy} ${thenBy}`; };
  flushSync(() => root.render(createElement(Show)));
  const text = host.textContent;
  root.unmount();
  return text;
};

afterEach(() => { vi.doUnmock("../../hooks/useIsMobile"); localStorage.clear(); });

describe("the Blitz view kept from before", () => {
  it("is the board on a computer, and always the list on a phone", async () => {
    expect(await settingsOn(false)).toBe("board project task");
    expect(await settingsOn(true)).toBe("list project task");
  });
});
