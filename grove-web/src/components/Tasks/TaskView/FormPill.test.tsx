import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormPill } from "./FormPill";
import { OrbitConversationContext } from "./conversation/OrbitConversationContext";
import { elicitationToSurvey, type AskFormDefinition } from "./formPillTypes";

const form: AskFormDefinition = {
  title: "Plan",
  questions: [
    { id: "a", title: "First", type: "text" },
    { id: "b", title: "Second", type: "text" },
  ],
};

describe("FormPill", () => {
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
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);

  it("submits the selected option and its note from one page", () => {
    const definition = elicitationToSurvey({
      request_id: "1", agent_name: "Agent",
      request: {
        mode: "form", message: "Ready?",
        requestedSchema: {
          required: ["ready"],
          properties: {
            ready: { type: "string", enum: ["Yes", "No"] },
            ready_note1: {
              type: "string", title: "Additional answer or note",
              _meta: { codex: { role: "user_note", questionId: "ready" } },
            },
          },
        },
      },
    })!;
    const onSubmit = vi.fn();
    act(() => root.render(<FormPill definition={definition} onSubmit={onSubmit} onDismiss={vi.fn()} />));
    expect(button("Next")).toBeUndefined();
    const note = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    act(() => container.querySelector<HTMLInputElement>('input[type="radio"]')!.click());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(note, "Saved");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => button("Submit")!.click());
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      answers: { ready: "Yes", ready_note1: "Saved" },
    }));
  });

  it("offers Submit only on the last question", () => {
    const onSubmit = vi.fn();
    act(() => root.render(
      <OrbitConversationContext.Provider value>
        <FormPill definition={form} onSubmit={onSubmit} onDismiss={() => {}} />
      </OrbitConversationContext.Provider>,
    ));
    expect(button("Submit")).toBeUndefined();
    act(() => button("Next")!.click());
    act(() => button("Submit")!.click());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
