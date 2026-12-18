import type { CommandDef } from "../types";

/**
 * Info panel commands: inside a task's workspace the digit keys open the
 * corresponding panel.
 */
export const INFOTAB_COMMANDS: CommandDef[] = [
  {
    id: "panel.stats.open",
    name: "Open Stats Panel",
    category: "Info Tabs",
    defaultBindings: [{ key: "Mod+Alt+1" }],
    scope: "workspace",
    defaultWhen: "inWorkspace",
  },
  {
    id: "panel.git.open",
    name: "Open Git Panel",
    category: "Info Tabs",
    defaultBindings: [{ key: "Mod+Alt+2" }],
    scope: "workspace",
    defaultWhen: "inWorkspace && !studioMode",
  },
  {
    id: "panel.notes.open",
    name: "Open Notes Panel",
    category: "Info Tabs",
    defaultBindings: [{ key: "Mod+Alt+3" }],
    scope: "workspace",
    defaultWhen: "inWorkspace",
  },
  {
    id: "panel.comments.open",
    name: "Open Comments Panel",
    category: "Info Tabs",
    defaultBindings: [{ key: "Mod+Alt+4" }],
    scope: "workspace",
    defaultWhen: "inWorkspace && !studioMode",
  },
];
