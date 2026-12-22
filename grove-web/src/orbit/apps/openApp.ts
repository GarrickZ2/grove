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

/** A new Session about an App that doesn't exist yet. */
export function startApp(message: string): void {
  draftNew(message);
  window.dispatchEvent(new CustomEvent("grove:navigate", { detail: { route: "new" } }));
}

const draftChange = (app: GroveApp) => draftNew(`Change my Grove App “${app.name}” (grove://apps/${app.id}): `);

function target(app: GroveApp) {
  if (!app.lastSession) return { route: "new" };
  const { projectId, taskId, chatId } = app.lastSession;
  return { route: "tasks", project_id: projectId, task_id: taskId, chat_id: chatId };
}

/** From Grove's own window: the Session that last changed the App, else a new one. */
export function changeApp(app: GroveApp): void {
  if (!app.lastSession) draftChange(app);
  window.dispatchEvent(new CustomEvent("grove:navigate", { detail: target(app) }));
}
