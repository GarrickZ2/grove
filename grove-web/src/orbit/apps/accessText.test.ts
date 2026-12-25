import { expect, it } from "vitest";
import { accessText } from "./accessText";

it("says how often a function runs", () => {
  const text = (value: string) => accessText({ kind: "schedule", name: "refresh", value, state: "allowed" });
  expect(text("5m")).toBe("Run refresh every 5 minutes in the background");
  expect(text("1h")).toBe("Run refresh every hour in the background");
  expect(text("1d")).toBe("Run refresh every day in the background");
});
