import { expect, it } from "vitest";
import { ownerName } from "./ownerName";

it("names a Grove as far as it is known", () => {
  expect(ownerName({ kind: "remote", port: 3900 })).toBe("Grove Remote · port 3900");
  expect(ownerName({ kind: "desktop" })).toBe("the Grove desktop app");
  expect(ownerName({ kind: "something new", port: 3005 })).toBe("another Grove · port 3005");
  expect(ownerName({})).toBeNull();
  expect(ownerName(null)).toBeNull();
});
