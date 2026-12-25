// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { lastSketchView, rememberSketchView } from "./sketchPlace";

const box = { x: 0, y: 0, width: 300, height: 200 };
beforeEach(() => localStorage.clear());

it("opens a sketch at the view it was left at", () => {
  rememberSketchView("a", { scrollX: 40, scrollY: -30, zoom: 2 });
  expect(lastSketchView("a", [box])).toEqual({ scrollX: 40, scrollY: -30, zoom: { value: 2 } });
  expect(lastSketchView("b", [box])).toEqual({});
});

it("leaves the view to the sketch when its drawing is elsewhere now", () => {
  rememberSketchView("a", { scrollX: -9000, scrollY: 0, zoom: 1 });
  expect(lastSketchView("a", [box])).toEqual({});
  expect(lastSketchView("a", [])).toEqual({});
});
