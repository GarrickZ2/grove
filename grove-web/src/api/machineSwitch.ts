import { requestAt, setMachineApiBase } from "./client";
import { openMachine, type MachineProfile } from "./machines";

/** How long a machine gets to answer before the switch is called off. */
const SWITCH_TIMEOUT_MS = 8000;

const reason = (error: unknown) => {
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) return "it didn't answer in time";
  return (error as { message?: string })?.message || "something went wrong";
};

/** Why the last switch to each machine failed, until a later one works. */
const failures = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => { for (const listener of listeners) listener(); };

export function machineSwitchFailure(id: string): string | null { return failures.get(id) ?? null; }
export function subscribeMachineSwitchFailures(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Where to reach a machine from this window, once it has answered a real request. */
export async function reachMachine(machine: Pick<MachineProfile, "id" | "name">): Promise<string> {
  try {
    const url = await openMachine(machine.id);
    // /config goes all the way to the machine and through its sign-in, the same
    // way everything after the switch will.
    await requestAt(url, "/api/v1/config", { signal: AbortSignal.timeout(SWITCH_TIMEOUT_MS) });
    if (failures.delete(machine.id)) changed();
    return url;
  } catch (error) {
    failures.set(machine.id, reason(error));
    changed();
    throw new Error(`Couldn't reach ${machine.name}: ${reason(error)}`, { cause: error });
  }
}

/**
 * Show another machine in this window. The window stays where it is until the
 * machine has answered; a failure throws with the reason and changes nothing.
 */
export async function switchMachine(machine: Pick<MachineProfile, "id" | "name">): Promise<void> {
  const url = await reachMachine(machine);
  setMachineApiBase(url, machine.name);
}

/** Back to the machine this window belongs to. */
export function switchHome() { setMachineApiBase(null); }
