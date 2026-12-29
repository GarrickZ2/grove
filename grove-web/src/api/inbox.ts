import { apiAt, getHomeApiBase } from "./client";
import type { HookEntryResponse } from "./hooks";
import type { MachineIcon, MachineStatus } from "./machines";

/** A machine and its notifications, as this window's own server reads them. */
export interface InboxMachine {
  id: string;
  name: string;
  icon: MachineIcon;
  status: MachineStatus;
  /** It passes its notifications on as they happen; an older Grove doesn't. */
  live: boolean;
  /** Why its notifications could not be read. */
  error: string | null;
  hooks: HookEntryResponse[];
}

export interface Inbox {
  /** The machine this window belongs to. */
  this: string;
  machines: InboxMachine[];
}

export type InboxRef = Pick<HookEntryResponse, "project_id" | "task_id" | "chat_id">;

const PATH = "/api/v1/machines/notifications";
// Always at home: only that server reaches every machine.
const home = () => apiAt(getHomeApiBase());

export function getInbox(machine?: string): Promise<Inbox> {
  return home().get<Inbox>(machine ? `${PATH}?machine=${encodeURIComponent(machine)}` : PATH);
}

/** No machine: the one this window belongs to. */
export function removeFromInbox(machineId: string | null, items: InboxRef[]): Promise<void> {
  return home().post(`${PATH}/remove`, {
    machine_id: machineId,
    items: items.map(({ project_id, task_id, chat_id }) => ({ project_id, task_id, chat_id })),
  });
}
