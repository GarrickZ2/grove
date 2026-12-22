import { describe, expect, it } from "vitest";
import type { ProjectListItem } from "../../api/projects";
import type { BlitzSession } from "./blitzModel";
import { startingProject } from "./blitzStore";

const project = (id: string, change: Partial<ProjectListItem> = {}) => ({ id, name: id, exists: true, archived: false, ...change }) as ProjectListItem;
const session = (projectId: string, updatedAt: number, buddy: BlitzSession["buddy"] = null) => ({ projectId, updatedAt, buddy }) as BlitzSession;

describe("startingProject", () => {
  const projects = [project("a"), project("b"), project("gone", { exists: false }), project("put-away", { archived: true })];
  const sessions = [session("a", 1), session("b", 5), session("gone", 9), session("put-away", 8)];

  it("is the one last shown on that machine, while it can still be used", () => {
    expect(startingProject({ projects, sessions }, "a")).toBe("a");
    expect(startingProject({ projects, sessions }, "gone")).toBe("b");
  });

  it("is otherwise the one last worked in, then any, then none", () => {
    expect(startingProject({ projects, sessions }, null)).toBe("b");
    expect(startingProject({ projects, sessions: [] }, null)).toBe("a");
    expect(startingProject(undefined, null)).toBeNull();
  });
});
