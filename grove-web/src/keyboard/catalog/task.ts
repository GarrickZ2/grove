import type { CommandDef } from "../types";

/**
 * Task lifecycle commands. These are the primary "noun" of grove — every
 * workflow starts by creating, working in, or archiving a task.
 *
 * Scopes:
 *   tasks      — TasksPage (no task open)
 *   workspace  — TaskView (inside a task)
 */
export const TASK_COMMANDS: CommandDef[] = [
  {
    id: "task.new",
    name: "New Task",
    category: "Task",
    description: "Create a new task on the current project",
    defaultBindings: [{ key: "Mod+Alt+n" }],
    scope: "tasks",
  },
  {
    id: "task.rename",
    name: "Rename Task",
    category: "Task",
    description: "Rename the current task",
    defaultBindings: [{ key: "F2" }],
    scope: "workspace",
    defaultWhen: "taskSelected",
  },
  {
    id: "task.archive",
    name: "Archive Task",
    category: "Task",
    description: "Archive the current task (preserves history)",
    scope: "workspace",
    defaultWhen: "taskSelected && !archived && canOperate",
  },
  {
    id: "task.reset",
    name: "Reset Task (Recreate Worktree)",
    category: "Task",
    description: "Discard the worktree and rebuild from the branch tip",
    scope: "workspace",
    defaultWhen: "taskSelected && canOperate",
  },
  {
    id: "task.clean",
    name: "Clean Task (Delete Worktree)",
    category: "Task",
    description: "Delete the worktree files; keeps the branch",
    scope: "workspace",
    defaultWhen: "taskSelected",
  },
];
