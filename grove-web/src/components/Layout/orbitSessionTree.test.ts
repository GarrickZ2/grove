import { describe, expect, it } from "vitest";
import { buildSessionTree, descendantsOf, strongestIndicator } from "./orbitSessionTree";

describe("buildSessionTree", () => {
  it("puts spawned sessions under their parent, in list order", () => {
    const tree = buildSessionTree([
      { id: "c2", parent_id: "p" },
      { id: "p" },
      { id: "c1", parent_id: "p" },
      { id: "g", parent_id: "c1" },
      { id: "u" },
    ]);
    expect(tree.roots.map((s) => s.id)).toEqual(["p", "u"]);
    expect(tree.children.get("p")?.map((s) => s.id)).toEqual(["c2", "c1"]);
    expect(descendantsOf(tree, "p").map((s) => s.id)).toEqual(["c2", "c1", "g"]);
  });

  it("shows a session whose parent is gone at the top", () => {
    const tree = buildSessionTree([{ id: "c", parent_id: "missing" }]);
    expect(tree.roots.map((s) => s.id)).toEqual(["c"]);
  });
});

describe("strongestIndicator", () => {
  it("prefers waiting over working over unread", () => {
    expect(strongestIndicator(["completed", "busy", null])).toBe("busy");
    expect(strongestIndicator(["busy", "waiting"])).toBe("waiting");
    expect(strongestIndicator([null, null])).toBeNull();
  });
});
