import { createContext } from "react";

export const BUDDY_NAVIGATE_EVENT = "grove-buddy-navigate";
export interface BuddyNavigationTarget { projectId: string; taskId: string; chatId: string; /** Open the Task's Code Review instead of the chat. */ review?: boolean }
/** Leaves the overlay for a session in an ordinary project. Never the Buddy's own Project: that stays inside Buddy. */
/** Opening a session on another machine moves the window there first; the rebuilt page goes on from here. */
let pending: BuddyNavigationTarget | null = null;
export function setPendingBuddyNavigation(target: BuddyNavigationTarget | null) { pending = target; }
export function takePendingBuddyNavigation() { const target = pending; pending = null; return target; }
export const BuddyNavigationContext = createContext<{ interfaceName: string; navigate: (target: BuddyNavigationTarget) => Promise<void> }>({ interfaceName: "Grove", navigate: async () => {} });
