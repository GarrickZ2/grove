import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelAnnotations } from "../../../../api/agentModels";
import { applyModelAnnotations } from "./modelAnnotations";
import { OrbitSetupChip } from "./OrbitSetupChip";

vi.mock("../../../../keyboard/useEscapeScope", () => ({ useEscapeScope: vi.fn() }));

const options = [
  { value: "ultra", label: "seed-code-ultrafast", description: "Agent's own" },
  { value: "turbo", label: "Seed-2.1-Turbo" },
  { value: "astra", label: "GPT-6.2-Astra" },
  { value: "dog", label: "Seed-Dogfooding" },
];

const annotations: ModelAnnotations = {
  plugin_id: "p",
  ttl_seconds: 30,
  order: ["turbo"],
  models: {
    ultra: {
      name: "Seed-Code-UltraFast",
      description: "Agent's own · reasoning and image input",
      badges: [{ text: "50% load", tone: "warning" }, { text: "0.01x", style: { color: "#22c55e", fontWeight: "700" } }],
      meter: { value: 0.5, color: "linear-gradient(90deg, #22c55e, #ef4444)" },
      styles: { name: { color: "#ff5500" } },
    },
    astra: { disabled: true, disabled_reason: "Load too high" },
    dog: { hidden: true },
  },
};

describe("model middleware in the model picker", () => {
  it("renames, reorders, hides and disables models, keeping a hidden current one", () => {
    const shown = applyModelAnnotations(options, annotations, "turbo");
    expect(shown.map((option) => option.value)).toEqual(["turbo", "ultra", "astra"]);
    expect(shown[1].label).toBe("Seed-Code-UltraFast");
    expect(shown[1].description).toBe("Agent's own · reasoning and image input");
    expect(shown[2].disabled).toBe(true);
    // The current model stays even when the plugin hides it.
    expect(applyModelAnnotations(options, annotations, "dog").map((option) => option.value)).toContain("dog");
    // No answer: the Agent's list as it came.
    expect(applyModelAnnotations(options, null, "turbo")).toBe(options);
  });

  describe("rendering", () => {
    let container: HTMLDivElement;
    let root: Root;
    beforeEach(() => {
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
    });
    afterEach(() => {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    });

    it("shows badges, meter and styles, refuses disabled models, and reports when it's shown", () => {
      const onSelect = vi.fn();
      const onShownChange = vi.fn();
      act(() => root.render(
        <OrbitSetupChip
          agentLabel="Trae"
          fields={[{ id: "model", kind: "model", label: "Model", value: "ultra", onSelect, onShownChange, options: applyModelAnnotations(options, annotations, "ultra") }]}
        />,
      ));
      // The chip shows the plugin's name for the current model.
      expect(container.querySelector(".oc-setup-chip")?.textContent).toContain("Seed-Code-UltraFast");
      act(() => container.querySelector<HTMLButtonElement>(".oc-setup-chip")!.click());
      expect(onShownChange).toHaveBeenLastCalledWith(true);
      act(() => container.querySelector<HTMLButtonElement>("button.oc-menu-row")!.click());

      const ultra = container.querySelector<HTMLButtonElement>('[data-option="ultra"]')!;
      expect(Array.from(ultra.querySelectorAll(".oc-sub-badge")).map((badge) => badge.textContent)).toEqual(["50% load", "0.01x"]);
      expect(ultra.querySelector<HTMLElement>('.oc-sub-badge[data-tone="warning"]')).not.toBeNull();
      expect(ultra.querySelectorAll<HTMLElement>(".oc-sub-badge")[1].style.fontWeight).toBe("700");
      const fill = ultra.querySelector<HTMLElement>(".oc-sub-meter-fill")!;
      expect(fill.style.width).toBe("50%");
      expect(fill.style.background).toContain("linear-gradient");
      expect(ultra.querySelector<HTMLElement>(".oc-sub-name")!.style.color).toBe("rgb(255, 85, 0)");

      const astra = container.querySelector<HTMLButtonElement>('[data-option="astra"]')!;
      expect(astra.disabled).toBe(true);
      expect(astra.title).toBe("Load too high");
      expect(container.querySelector('[data-option="dog"]')).toBeNull();
      expect(Array.from(container.querySelectorAll("[data-option]")).map((row) => row.getAttribute("data-option"))).toEqual(["turbo", "ultra", "astra"]);

      act(() => astra.click());
      expect(onSelect).not.toHaveBeenCalled();
      act(() => container.querySelector<HTMLButtonElement>('[data-option="turbo"]')!.click());
      expect(onSelect).toHaveBeenCalledWith("turbo");
      expect(onShownChange).toHaveBeenLastCalledWith(false);
    });
  });
});
