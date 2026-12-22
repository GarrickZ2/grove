import { expect, it } from "vitest";
import { moveKey, withNewKeys } from "./blitzOrder";

it("puts a group before or after another, past ones not on screen", () => {
  expect(moveKey(["a", "b", "c", "d"], "d", "b", "before")).toEqual(["a", "d", "b", "c"]);
  expect(moveKey(["a", "b", "c", "d"], "a", "c", "after")).toEqual(["b", "c", "a", "d"]);
  const order = ["a", "b"];
  expect(moveKey(order, "a", "a", "after")).toBe(order);
  expect(moveKey(order, "a", "gone", "after")).toBe(order);
});

it("never moves the known ones for a new one", () => {
  const order = ["m1|a", "m1|b"];
  expect(withNewKeys(order, ["m1|b", "m1|a"])).toBe(order);
  expect(withNewKeys(order, ["m1|new", "m1|b", "m2|x"])).toEqual(["m1|new", "m1|a", "m1|b", "m2|x"]);
  expect(withNewKeys(["m1"], ["m2", "m1"])).toEqual(["m1", "m2"]);
  expect(withNewKeys([], ["m2|x", "m1|a"])).toEqual(["m2|x", "m1|a"]);
});
