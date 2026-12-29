import { useEffect, useState } from "react";
import { getSpeakingProviderSchema } from "../../../../api";
import type { ProviderProfile } from "../../../../components/AI/types";

export interface VoiceModel {
  providerId: string;
  id: string;
  label: string;
  detail: string;
}

/** The voice models of every account that can speak. */
export function useVoiceModels(providers: ProviderProfile[]): VoiceModel[] {
  const [models, setModels] = useState<VoiceModel[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all(providers.filter((provider) => provider.supportsSpeaking).map(async (provider) => {
      const schema = await getSpeakingProviderSchema(provider.id).catch(() => null);
      const options = schema?.fields.find((field) => field.type === "select")?.options ?? [];
      return options.map((option): VoiceModel => ({
        providerId: provider.id,
        id: option.value,
        label: option.label,
        detail: [option.badge, ...(option.metadata ?? [])].filter(Boolean).join(" · "),
      }));
    })).then((lists) => { if (live) setModels(lists.flat()); });
    return () => { live = false; };
  }, [providers]);
  return models;
}
