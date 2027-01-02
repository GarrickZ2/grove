import { expect, it } from "vitest";
import { accessText, sharedText } from "./accessText";

it("says how often a function runs", () => {
  const text = (value: string) => accessText({ kind: "schedule", name: "refresh", value, state: "allowed", write: false, share: null });
  expect(text("5m")).toBe("Run refresh every 5 minutes in the background");
  expect(text("1h")).toBe("Run refresh every hour in the background");
  expect(text("1d")).toBe("Run refresh every day in the background");
});

it("says that an app records", () => {
  expect(accessText({ kind: "microphone", name: "microphone", value: "microphone", state: "allowed", write: false, share: null })).toBe("Use the microphone");
});

it("says what a folder allows the app and the people it is shared with", () => {
  const films = { kind: "folder", name: "films", value: "/data/Films", state: "allowed", write: true, share: "read" } as const;
  expect(accessText(films)).toBe("Read, change and remove files in /data/Films");
  expect(accessText({ ...films, write: false })).toBe("Read files in /data/Films");
  expect(sharedText(films, "read")).toBe("See all files in /data/Films");
  expect(sharedText(films, "write")).toBe("See, change and remove all files in /data/Films");
});
