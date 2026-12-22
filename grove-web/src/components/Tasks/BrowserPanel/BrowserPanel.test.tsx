// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getBrowserStatus, getComputerShots } from "../../../api/browser";
import { BrowserPanel } from "./BrowserPanel";

vi.mock("../../../api/browser", () => ({
  getBrowserStatus: vi.fn(),
  getComputerShots: vi.fn(),
  computerScreenshotPath: () => "/shot",
  browserStreamUrl: vi.fn(),
  closeComputerTab: vi.fn(),
  switchBrowserTab: vi.fn(),
}));
vi.mock("../../../orbit/studio/useSignedUrl", () => ({ useSignedUrl: () => null }));

let show: (visible: boolean) => void;
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      show = (visible) => callback([{ isIntersecting: visible }]);
    }
    observe() {}
    disconnect() {}
  });
  vi.mocked(getBrowserStatus).mockResolvedValue({ active: false, target: null, connected: [] } as never);
  vi.mocked(getComputerShots).mockResolvedValue([]);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<BrowserPanel projectId="p" taskId="t" />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("asks for its status only while it is in view", async () => {
  await wait(5000);
  expect(getBrowserStatus).not.toHaveBeenCalled();
  expect(getComputerShots).not.toHaveBeenCalled();

  await act(async () => show(true));
  expect(getBrowserStatus).toHaveBeenCalledTimes(1);
  await wait(3000);
  expect(getBrowserStatus).toHaveBeenCalledTimes(3);
  expect(getComputerShots).toHaveBeenCalledTimes(3);

  await act(async () => show(false));
  await wait(5000);
  expect(getBrowserStatus).toHaveBeenCalledTimes(3);

  await act(async () => show(true));
  expect(getBrowserStatus).toHaveBeenCalledTimes(4);
});
