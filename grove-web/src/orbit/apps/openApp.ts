import type { GroveApp } from "../../api/apps";
import { getMachineApiBase } from "../../api/client";
import { invokeQuiet, isTauriShell } from "../../utils/tauriShell";
import { isUntouchedStarter } from "./appStarters";

/** Open an App in its own window, or its own tab in a browser. */
export function openApp({ id, name }: Pick<GroveApp, "id" | "name">): void {
  if (isTauriShell) {
    void invokeQuiet("app_open", { id, name, machineBase: getMachineApiBase() });
    return;
  }
  const path = `/apps/${id}`;
  // The tab must keep its opener: that is how it learns which machine this is.
  if (!window.open(path, `grove-app-${id}`)) window.location.assign(path);
}

const NEW_DRAFT_KEY = "grove-orbit-new-draft-html";

/** Put a message in the New page's composer, unsent; the user picks the Project there. */
function draftNew(message: string) {
  const holder = document.createElement("div");
  holder.textContent = message;
  const html = holder.innerHTML;
  try {
    // A message already being written there stays, below this.
    const written = localStorage.getItem(NEW_DRAFT_KEY) ?? "";
    const text = new DOMParser().parseFromString(written, "text/html").body.textContent ?? "";
    localStorage.setItem(NEW_DRAFT_KEY, html + (text.trim() && !isUntouchedStarter(text) ? `<br>${written}` : ""));
  } catch { /* the page opens without the draft */ }
}

/** A new Session about an App, its message written and unsent. */
export function startApp(message: string): void {
  draftNew(message);
  window.dispatchEvent(new CustomEvent("grove:navigate", { detail: { route: "new" } }));
}

/** Roles of its own are an Agent's to write: a message that asks for them, for the user to finish. */
export function askToShare(app: GroveApp): void {
  startApp(`Get my Grove App “${app.name}” (grove://apps/${app.id}) ready to share: add roles for the people I send it to, try each one, then ask me to release it. They should be able to `);
}
