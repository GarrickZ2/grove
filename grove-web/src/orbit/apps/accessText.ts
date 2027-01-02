import type { AccessLevel, AppAccessItem } from "../../api/apps";
import { shortenPath } from "../../utils/path";

const UNITS: Record<string, string> = { m: "minute", h: "hour", d: "day" };

/** `5m` as "every 5 minutes". */
function everyText(value: string): string {
  const count = Number.parseInt(value, 10);
  const unit = UNITS[value.slice(-1)] ?? "";
  return count === 1 ? `every ${unit}` : `every ${count} ${unit}s`;
}

/** What an item lets the App do. */
export function accessText({ kind, name, value, write }: AppAccessItem): string {
  if (kind === "schedule") return `Run ${name} ${everyText(value)} in the background`;
  if (kind === "network") return `Connect to ${value}`;
  if (kind === "command") {
    const executable = name.split(/[\\/]/).pop();
    return `Run ${executable || name}`;
  }
  if (kind === "microphone") return "Use the microphone";
  return `${write ? "Read, change and remove" : "Read"} files in ${shortenPath(value)}`;
}

/** What people get when the user shares an item. */
export function sharedText({ kind, value }: AppAccessItem, level: AccessLevel): string {
  if (kind === "network") return `Connect to ${value} from this computer`;
  return `${level === "write" ? "See, change and remove" : "See"} all files in ${shortenPath(value)}`;
}
