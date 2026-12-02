import { describe, expect, it } from "vitest";
import { callSignals, clip, permissionOption, type CallPermission, type CallSnapshot } from "./callSignals";

const idle: CallSnapshot = { busy: false, activity: null, permission: null, reply: "" };
const permission: CallPermission = {
  id: "p1",
  description: "Run pnpm install",
  options: [
    { option_id: "a", name: "Allow once", kind: "allow_once" },
    { option_id: "b", name: "Always allow", kind: "allow_always" },
    { option_id: "c", name: "Deny", kind: "reject_once" },
  ],
};

describe("callSignals", () => {
  it("keeps progress quiet and speaks only when the turn ends", () => {
    const working = { ...idle, busy: true };
    expect(callSignals(idle, working)).toEqual([{ kind: "context", text: "Work on the user's request has started." }]);
    const editing = { ...working, activity: "Edit login.spec.ts" };
    expect(callSignals(working, editing)).toEqual([]);
    const done = { ...idle, reply: "All **20** runs passed." };
    expect(callSignals(editing, done)).toEqual([{ kind: "speak", text: "[Grove] Done. Result: All **20** runs passed." }]);
    // Worded as the line's own work, never as another agent's.
    expect(callSignals(editing, done)[0].text).not.toContain("Codex");
  });

  it("speaks a new permission request once", () => {
    const asking = { ...idle, busy: true, permission };
    const [signal] = callSignals({ ...idle, busy: true }, asking);
    expect(signal.kind).toBe("speak");
    expect(signal.text).toContain("Run pnpm install");
    expect(callSignals(asking, { ...asking })).toEqual([]);
  });
});

describe("permissionOption", () => {
  it("maps the spoken choice to an offered option", () => {
    expect(permissionOption(permission, "allow_once")?.option_id).toBe("a");
    expect(permissionOption(permission, "allow_always")?.option_id).toBe("b");
    expect(permissionOption(permission, "deny")?.option_id).toBe("c");
    expect(permissionOption({ ...permission, options: [permission.options[0]] }, "allow_always")?.option_id).toBe("a");
  });
});

describe("clip", () => {
  it("drops code blocks and long tails", () => {
    expect(clip("see ```\nlong code\n``` done")).toBe("see [code] done");
    expect(clip("x".repeat(20), 10)).toBe(`${"x".repeat(10)}…`);
  });
});
