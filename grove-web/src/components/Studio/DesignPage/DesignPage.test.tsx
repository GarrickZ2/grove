// @vitest-environment jsdom
import { act, useEffect, useImperativeHandle, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listDesigns, uploadDesignCapture } from "../../../api/designs";
import { DesignPage } from "./DesignPage";

let commentsChanged: () => void;
let finishDrawing: () => void;

vi.mock("../../../api/designs", async (original) => ({
  ...(await original<object>()),
  createDesignSession: vi.fn(async () => "token"),
  listDesigns: vi.fn(),
  listDesignComments: vi.fn(async () => ({ comments: [] })),
  getDesignPage: vi.fn(async () => "<p>Page</p>"),
  updateDesignLayout: vi.fn(async () => {}),
  uploadDesignCapture: vi.fn(async () => {}),
}));
vi.mock("../../../hooks/useCommentsChanged", () => ({
  useCommentsChanged: (_project: string, _task: string, reload: () => void) => { commentsChanged = reload; },
}));
vi.mock("../../../context", () => ({ useBanner: () => ({ showBanner: () => {} }) }));
vi.mock("./DesignBoard", () => ({ DesignBoard: () => null }));
// A page that is ready soon, and drawn when the test says so.
vi.mock("./DesignFrame", () => ({
  DesignFrame: function Frame({ ref, onReady }: { ref: Ref<unknown>; onReady: (report: object) => void }) {
    useImperativeHandle(ref, () => ({
      capture: () => new Promise((resolve) => {
        finishDrawing = () => resolve({ image: "png", report: { height: 100, issues: [] } });
      }),
    }));
    useEffect(() => {
      const timer = setTimeout(() => onReady({ height: 100 }), 10);
      return () => clearTimeout(timer);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- once, like a page load
    }, []);
    return null;
  },
}));

const page = { file: "home.html", title: "Home", version: "v1", capture_version: null, width: 100, height: 100 };
const design = { slug: "app", name: "App", is_system: false, pages: [page], labels: [], marks: [] };

let show: (visible: boolean) => void;
let host: HTMLDivElement;
let root: Root;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const render = (busy: boolean) => act(async () => root.render(<DesignPage projectId="p" taskId="t" isChatBusy={busy} />));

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
  vi.mocked(listDesigns).mockResolvedValue([design] as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render(true);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("reads the designs only while it is shown, and at once when it is shown again", async () => {
  await act(async () => show(true));
  const before = vi.mocked(listDesigns).mock.calls.length;
  await wait(5000);
  expect(listDesigns).toHaveBeenCalledTimes(before + 2);

  await act(async () => show(false));
  vi.mocked(listDesigns).mockClear();
  await wait(30_000);
  await render(false);
  await act(async () => commentsChanged());
  await wait(30_000);
  expect(listDesigns).not.toHaveBeenCalled();

  await act(async () => show(true));
  expect(listDesigns).toHaveBeenCalledTimes(1);
});

it("reports nothing for a page it was drawing when it was hidden, and draws it again when shown", async () => {
  await wait(500);
  await act(async () => show(false));
  await act(async () => finishDrawing());
  await wait(60_000);
  expect(uploadDesignCapture).not.toHaveBeenCalled();

  await act(async () => show(true));
  await wait(500);
  await act(async () => finishDrawing());
  expect(uploadDesignCapture).toHaveBeenCalledTimes(1);
  expect(uploadDesignCapture).toHaveBeenCalledWith("p", "t", "app", "home.html", { version: "v1", image: "png", report: { height: 100, issues: [] } });
});
