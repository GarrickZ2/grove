import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BlitzContext, type BlitzData } from "./blitzContext";
import type { BlitzItem } from "./blitzModel";
import { BlitzSessionMenu } from "./BlitzSessionMenu";

const item = { key: "m2|p:t:c", title: "Session", machineId: "m2" } as BlitzItem;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const open = (status: string) => {
  const onAct = vi.fn();
  const data = { live: { [item.key]: { status } }, act: onAct } as unknown as BlitzData;
  act(() => root.render(<BlitzContext.Provider value={data}><BlitzSessionMenu item={item} triggerClassName="more" /></BlitzContext.Provider>));
  act(() => host.querySelector<HTMLButtonElement>(".more")!.click());
  const entry = (label: string) => [...document.querySelectorAll("button")].find((button) => button.textContent === label)!;
  return { onAct, entry };
};

it("acts on its Session", () => {
  const { onAct, entry } = open("idle");
  act(() => entry("Archive").click());
  expect(onAct).toHaveBeenCalledWith(item, "archive");
});

it("leaves a running Session its name only", () => {
  const { entry } = open("busy");
  expect(entry("Rename").disabled).toBe(false);
  expect(entry("Archive").disabled).toBe(true);
  expect(entry("Delete").disabled).toBe(true);
});
