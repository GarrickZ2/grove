import type { AppAccessItem } from "../../api/apps";
import { shortenPath } from "../../utils/path";

/** What allowing an item lets the App do. */
export function accessText({ kind, value }: AppAccessItem): string {
  return kind === "folder" ? `Read files in ${shortenPath(value)}` : `Connect to ${value}`;
}

export const pendingAccess = (items: AppAccessItem[]) => items.filter((item) => item.state === "pending");
