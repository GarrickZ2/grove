// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CallAgent, CallSettings } from "../../../../api/call";

const server = vi.hoisted(() => ({ picked: "agent_a", saves: [] as Array<() => void>, synced: [] as string[] }));
const names: Record<string, string> = { agent_a: "First", agent_b: "Second", agent_c: "Third" };
const agent = (id: string) => ({
  agent_id: id, name: names[id], language: "en", first_message: "", prompt: "", llm: "", temperature: 0,
  voice: { voice_id: "v", name: "Voice", preview_url: "", language: "en", accent: "", gender: "", age: "", use_case: "", locale: "", owner_id: "", description: "", languages: [], verified: [] },
  tts_model: "eleven_flash_v2", stability: 0.5, similarity_boost: 0.8, speed: 1, turn_timeout: 7, max_duration_seconds: 600,
  missing_tools: false, stub_prompt: false,
}) as unknown as CallAgent;

vi.mock("../../../../api/call", () => ({
  getCallSettings: async () => ({ enabled: true, providerId: "p", agentId: server.picked }),
  saveCallSettings: (next: CallSettings) => new Promise((resolve) => server.saves.push(() => { server.picked = next.agentId; resolve(next); })),
  getCallAgent: async (id?: string) => agent(id ?? server.picked),
  syncCallAgent: async (draft: CallAgent) => { server.synced.push(draft.agent_id); return draft; },
  createCallAgent: vi.fn(),
  listCallAgents: async () => Object.entries(names).map(([agent_id, name]) => ({ agent_id, name, grove: true, created_at: 0 })),
  listCallLlms: async () => [],
  listCallVoiceModels: async () => [],
}));
vi.mock("../../../../components/AI/useAISettingsData", () => ({ useProviderProfiles: () => ({ providers: [{ id: "p", type: "elevenlabs" }], loading: false }) }));

import { CallPage } from "./CallPage";

let container: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
const open = async () => { await act(async () => root.render(<CallPage />)); await settle(); };
const nameField = () => container.querySelector<HTMLInputElement>('[aria-label="Agent name"]');
const press = (selector: string, text: string) => act(() => {
  [...container.querySelectorAll<HTMLElement>(selector)].find((item) => item.textContent?.includes(text))!.click();
});
const pick = async (name: string) => { press("button", "Switch agent"); press("[role=menuitemradio]", name); await settle(); };
const finishSave = async () => { server.saves.shift()!(); await settle(); };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  server.saves = [];
  server.synced = [];
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it("shows and syncs the Agent switched to, however slow the save is", async () => {
  await open();
  expect(nameField()?.value).toBe("First");
  await pick("Second");
  expect(server.saves).toHaveLength(1);
  expect(nameField()).toBeNull();
  await finishSave();
  expect(nameField()?.value).toBe("Second");

  press("button", "Switch agent");
  expect(container.querySelector('[role=menuitemradio][aria-checked="true"]')?.textContent).toContain("Second");
  press("button", "Sync");
  await settle();
  expect(server.synced).toEqual(["agent_b"]);
});

it("lists nothing to press while the switched-to Agent is read", async () => {
  await open();
  await pick("Third");
  expect(container.querySelector(".ost-vc-loading")).not.toBeNull();
  await finishSave();
  expect(nameField()?.value).toBe("Third");
});
