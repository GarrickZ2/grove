import { useState } from "react";
import { modelsFor, speechLabels } from "../../../../components/AI/modelCheck";
import type { ModelUse, ProviderModel } from "../../../../components/AI/types";
import type { ModelRow } from "./ModelPicker";
import { Notice } from "./VoiceControls";

function detailOf(model: ReturnType<typeof modelsFor>[number], use: ModelUse) {
  const retires = model.info?.retires ? `Shuts down ${model.info.retires}` : "";
  if (model.state === "fails") return (use === "speech" ? model.check?.speechError : model.check?.textError) ?? "";
  // Text models are too many to test ahead, so not being tested is no news.
  const labels = use === "speech" ? (model.state === "works" ? speechLabels(model.check) : ["Not tested"]) : [];
  return [...labels, retires].filter(Boolean).join(" · ");
}

/** Choose a model for a use. One that wasn't tested for it is tested first, and only kept if it works. */
export function useModelChoice({ use, models, onTest, onChange }: {
  use: ModelUse;
  models: ProviderModel[];
  onTest: (providerId: string, model: string, use: ModelUse) => Promise<string | null>;
  onChange: (providerId: string, model: string) => void;
}) {
  const [testing, setTesting] = useState<{ providerId: string; model: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const offered = modelsFor(models, use);

  const choose = async (providerId: string, model: string) => {
    setError(null);
    if (!model || offered.some((item) => item.providerId === providerId && item.id === model && item.state === "works")) {
      onChange(providerId, model);
      return;
    }
    setTesting({ providerId, model });
    try {
      const reason = await onTest(providerId, model, use);
      if (reason) setError(`${model}: ${reason}`);
      else onChange(providerId, model);
    } catch (cause) {
      setError((cause as { message?: string } | null)?.message ?? "The test failed.");
    }
    setTesting(null);
  };

  return {
    rows: offered.map((model): ModelRow => ({
      providerId: model.providerId,
      id: model.id,
      detail: detailOf(model, use),
      quiet: model.state === "fails",
    })),
    testing,
    notice: error ? <Notice>{error}</Notice> : null,
    choose: (providerId: string, model: string) => void choose(providerId, model),
  };
}
