import { describe, expect, it } from "vitest";
import { elicitationToSurvey, type AcpElicitationSnapshot } from "./formPillTypes";
import { answerValues } from "./surveyAnswers";

function snapshot(properties: Record<string, Record<string, unknown>>): AcpElicitationSnapshot {
  return {
    request_id: "request-1",
    agent_name: "Test Agent",
    request: {
      mode: "form",
      message: "Tell me about the deployment",
      requestedSchema: {
        title: "Deployment",
        properties,
        required: ["environment"],
      },
    },
  };
}

describe("elicitationToSurvey", () => {
  it("maps ACP form constraints into the shared survey model", () => {
    const result = elicitationToSurvey(snapshot({
      environment: {
        type: "string",
        title: "Environment",
        oneOf: [
          { const: "staging", title: "Staging" },
          { const: "production", title: "Production" },
        ],
      },
      replicas: {
        type: "integer",
        minimum: 1,
        maximum: 10,
        default: 2,
      },
      regions: {
        type: "array",
        items: { type: "string", enum: ["us", "eu"] },
        minItems: 1,
      },
    }));

    expect(result?.title).toBe("Deployment");
    expect(result?.questions).toEqual([
      expect.objectContaining({
        id: "environment",
        type: "single_choice",
        required: true,
        allowCustom: false,
        options: [
          { id: "staging", label: "Staging", description: undefined },
          { id: "production", label: "Production", description: undefined },
        ],
      }),
      expect.objectContaining({
        id: "replicas",
        type: "number",
        integer: true,
        minimum: 1,
        maximum: 10,
        default: 2,
      }),
      expect.objectContaining({
        id: "regions",
        type: "multi_choice",
        minItems: 1,
        allowCustom: false,
      }),
    ]);
  });

  it("rejects unknown property types instead of rendering raw input", () => {
    expect(elicitationToSurvey(snapshot({ secret: { type: "object" } }))).toBeNull();
  });

  it("groups optional notes by field ID and preserves independent questions", () => {
    const definition = elicitationToSurvey(snapshot({
      environment_note: { type: "string" },
      environment: { type: "string", enum: ["Prod", "Test"] },
      reason: { type: "string" },
      reason_note: { type: "string" },
    }))!;
    expect(definition.questions.map(q => q.id)).toEqual(["environment", "reason", "reason_note"]);
    expect(definition.questions[0].note?.id).toBe("environment_note");
  });

  it("shows a question and its Other field as one question", () => {
    const definition = elicitationToSurvey(snapshot({
      question_0: { type: "string", title: "Scope", oneOf: [{ const: "A", title: "A" }, { const: "B", title: "B" }] },
      question_0_custom: { type: "string", title: "Other" },
      question_1: { type: "array", title: "Pick", items: { anyOf: [{ const: "X", title: "X" }] } },
      question_1_custom: { type: "string", title: "Other" },
    }))!;
    expect(definition.questions.map((q) => q.id)).toEqual(["question_0", "question_1"]);
    expect(definition.questions[0]).toMatchObject({ allowCustom: true, customField: "question_0_custom" });
    expect(answerValues(definition, {
      question_0: { type: "single_choice", selectedOption: "A", useCustom: true, customText: " mine " },
      question_1: { type: "multi_choice", selectedOptions: ["X"], useCustom: true, customText: "Y" },
    })).toEqual({ question_0_custom: "mine", question_1: ["X"], question_1_custom: "Y" });
  });
});
