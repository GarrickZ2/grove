import type { CommandDef } from "../types";

/**
 * Mode-switching commands — IDE layout, fullscreen, theme.
 */
export const MODE_COMMANDS: CommandDef[] = [
  {
    id: "mode.ide.layout.toggle",
    name: "Toggle Agent Layout",
    category: "Mode",
    scope: "workspace",
  },
  {
    id: "mode.fullscreen.toggle",
    name: "Toggle Fullscreen",
    category: "Mode",
    scope: "workspace",
    defaultWhen: "inWorkspace",
  },
  {
    id: "mode.theme.toggle",
    name: "Toggle Theme (Dark/Light)",
    category: "Mode",
  },
];
