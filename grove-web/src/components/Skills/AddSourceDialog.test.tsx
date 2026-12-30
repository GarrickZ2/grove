import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AddSourceDialog } from "./AddSourceDialog";

vi.mock("../../api", () => ({ addSource: vi.fn(), updateSource: vi.fn() }));
vi.mock("../Projects/useBrowseFolder", () => ({ useBrowseFolder: () => ({ browseFolder: vi.fn(), folderPicker: null }) }));
vi.mock("../../keyboard", () => ({ useCommand: vi.fn(), useKeyboardScope: vi.fn() }));

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));

it("takes the address first and names the source after it", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => root.render(<AddSourceDialog isOpen editingSource={null} onClose={() => {}} onSaved={() => {}} />));
  const [url, name] = [...document.querySelectorAll("input")];
  expect(document.activeElement).toBe(url);
  expect(url.getAttribute("aria-label")).toBe("Repository URL");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(url, "https://github.com/acme/tools");
    url.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(name.value).toContain("tools");
  await act(async () => root.unmount());
  container.remove();
});
