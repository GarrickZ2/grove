import { lazyPart } from "./utils/lazyPart";
// Its styles come at the start, in their place in the cascade.
import "@xterm/xterm/css/xterm.css";

/* Parts more than one window uses. */

export const XTerminal = lazyPart(() => import("./components/Tasks/TaskDetail/XTerminal").then((m) => m.XTerminal));
