import { Archive, Pencil, Trash2 } from "lucide-react";
import { DropdownMenu } from "../../components/ui/DropdownMenu";
import { useBlitzData } from "./blitzContext";
import type { BlitzItem } from "./blitzModel";

const RUNNING = ["busy", "permission_required", "connecting"];

/** What can be done to a Session from its row or card, whichever machine it is on: the sidebar's own menu. */
export function BlitzSessionMenu({ item, triggerClassName }: { item: BlitzItem; triggerClassName: string }) {
  const { live, act } = useBlitzData();
  const running = RUNNING.includes(live[item.key]?.status ?? "");
  return (
    <DropdownMenu portal compact appearance="orbit" placement="bottom" ariaLabel={`More actions for ${item.title}`} triggerClassName={triggerClassName} items={[
      { id: "rename", label: "Rename", icon: Pencil, onClick: () => act(item, "rename") },
      { id: "archive", label: "Archive", icon: Archive, disabled: running, onClick: () => act(item, "archive") },
      { id: "delete", label: "Delete", icon: Trash2, variant: "danger", dividerBefore: true, disabled: running, onClick: () => act(item, "delete") },
    ]} />
  );
}
