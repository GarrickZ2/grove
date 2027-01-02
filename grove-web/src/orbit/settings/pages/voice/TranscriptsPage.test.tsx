import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deleteTranscript, getTranscriptStats, listTranscripts } from "../../../../api/ai";
import { TranscriptsPage } from "./TranscriptsPage";
import { formatRecording, formatSpeaking, wordsPerMinute } from "./transcriptFormat";

vi.mock("../../../../api/ai", () => ({ deleteTranscript: vi.fn(async () => {}), getTranscriptStats: vi.fn(), listTranscripts: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  vi.mocked(getTranscriptStats).mockResolvedValue({
    words: 300, durationMs: 120_000, recordings: 2,
    days: [{ day: "2026-12-30", words: 100 }, { day: "2026-12-31", words: 200 }],
    apps: [{ app: "Notes", words: 300 }],
  });
  vi.mocked(listTranscripts).mockResolvedValue([{ id: 7, text: "Ship it", app: "Notes", durationMs: 4000, createdAt: "2026-12-31T10:00:00Z" }]);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the figures and copies or deletes a text", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await act(async () => root.render(<TranscriptsPage />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  expect([...container.querySelectorAll("dd")].map((el) => el.textContent)).toEqual(["300", "2 min", "150", "2"]);
  expect(container.textContent).toContain("Ship it");
  const press = (label: string) => act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
  await press("Copy transcript");
  expect(writeText).toHaveBeenCalledWith("Ship it");
  await press("Delete transcript");
  expect(deleteTranscript).toHaveBeenCalledWith(7);
  expect(container.textContent).not.toContain("Ship it");
});

it("formats durations", () => {
  expect([formatSpeaking(9_000), formatSpeaking(6_720_000), formatRecording(72_000), wordsPerMinute(0, 0)]).toEqual(["9 s", "1 h 52 min", "1:12", "—"]);
});
