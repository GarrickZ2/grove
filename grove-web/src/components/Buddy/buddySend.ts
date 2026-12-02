/** Something outside the conversation (its settings, say) asks the Buddy for something as the user. */
export const BUDDY_SEND_EVENT = "grove-buddy-send";
export type BuddySendDetail = { buddyId: string; text: string };

export function askBuddy(buddyId: string, text: string) {
  window.dispatchEvent(new CustomEvent<BuddySendDetail>(BUDDY_SEND_EVENT, { detail: { buddyId, text } }));
}
