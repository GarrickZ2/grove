import type { AppAccessItem } from "../../api/apps";
import { shortenPath } from "../../utils/path";

const UNITS: Record<string, string> = { m: "minute", h: "hour", d: "day" };

/** `5m` as "every 5 minutes". */
function everyText(value: string): string {
  const count = Number.parseInt(value, 10);
  const unit = UNITS[value.slice(-1)] ?? "";
  return count === 1 ? `every ${unit}` : `every ${count} ${unit}s`;
}

/** What an item lets the App do. */
export function accessText({ kind, name, value }: AppAccessItem): string {
  if (kind === "schedule") return `Run ${name} ${everyText(value)} in the background`;
  return kind === "folder" ? `Read files in ${shortenPath(value)}` : `Connect to ${value}`;
}
