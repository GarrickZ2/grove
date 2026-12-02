import { useEffect, useState } from "react";
import { Laptop } from "lucide-react";
import { getMachines } from "../../api/machines";

/** Where these Buddies live: the machine this Grove runs on. */
export function BuddySidebarFooter() {
  const [machine, setMachine] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getMachines(controller.signal).then(overview => setMachine(overview.this.name)).catch(() => {});
    return () => controller.abort();
  }, []);
  if (!machine) return null;
  return <div className="buddy-sidebar-footer" title={`Buddies on ${machine}`}><Laptop size={14} aria-hidden="true" /><span>{machine}</span></div>;
}
