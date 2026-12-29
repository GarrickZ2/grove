import { useState } from "react";
import { Combobox, type ComboboxOption } from "../../../../components/ui";
import { takesTypedModels } from "../../../../components/AI/modelCheck";
import type { ProviderProfile } from "../../../../components/AI/types";
import { ProviderLogo } from "./VoiceControls";

export interface ModelRow {
  providerId: string;
  id: string;
  label?: string;
  detail?: string;
  /** Listed only when searched for. */
  quiet?: boolean;
}

const keyOf = (providerId: string, id: string) => (id ? JSON.stringify([providerId, id]) : "");

/** One list of models across providers, with a search and a provider filter. */
export function ModelPicker({ providers, rows, providerId, model, onChange, typed = false, clearable = false, disabled = false, placeholder = "Choose a model", wide = false }: {
  providers: ProviderProfile[];
  rows: ModelRow[];
  /** The chosen model and whose it is. */
  providerId: string;
  model: string;
  onChange: (providerId: string, model: string) => void;
  /** Models that aren't listed can be typed in. */
  typed?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  placeholder?: string;
  /** Fill the form column instead of the end of a row. */
  wide?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState("");
  const query = search.trim();
  const shown = providers.filter((provider) => !only || provider.id === only);
  const option = (provider: ProviderProfile, row: ModelRow): ComboboxOption => ({
    id: keyOf(provider.id, row.id),
    value: keyOf(provider.id, row.id),
    label: row.label ?? row.id,
    description: [provider.name, row.detail].filter(Boolean).join(" · "),
    icon: <span className="ost-v-optlogo"><ProviderLogo type={provider.type} /></span>,
  });
  const find = (id: string) => providers.find((provider) => provider.id === id);
  const options = rows.flatMap((row) => {
    const provider = shown.find((item) => item.id === row.providerId);
    if (!provider || (row.quiet && !query)) return [];
    const found = `${row.label ?? ""} ${row.id} ${provider.name}`.toLowerCase().includes(query.toLowerCase());
    return found ? [option(provider, row)] : [];
  });
  const unlisted = typed && query
    ? shown
      .filter((provider) => takesTypedModels(provider.type) && !rows.some((row) => row.providerId === provider.id && row.id === query))
      .map((provider) => option(provider, { providerId: provider.id, id: query, detail: "Not listed" }))
    : [];
  const owner = find(providerId);
  const chosen = owner && model
    ? option(owner, rows.find((row) => row.providerId === providerId && row.id === model) ?? { providerId, id: model })
    : undefined;

  return (
    <div className={wide ? undefined : "ost-picker"}>
      <Combobox
        triggerClassName="ost-v-select"
        options={[
          ...(chosen && clearable && !query ? [{ id: "none", value: "", label: "None" }] : []),
          ...options,
          ...unlisted,
        ]}
        selected={chosen}
        value={chosen?.value ?? ""}
        onChange={(value) => {
          const [nextProvider, nextModel] = value ? JSON.parse(value) as [string, string] : ["", ""];
          onChange(nextProvider, nextModel);
        }}
        placeholder={placeholder}
        allowCustom={false}
        disabled={disabled}
        searchable
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search models"
        emptyText="No models found"
        size="compact"
        dropdownMinWidth={380}
        dropdownMaxHeight={360}
        header={providers.length > 1 ? (
          <div className="ost-v-filter" role="group" aria-label="Provider">
            {[{ id: "", name: "All" }, ...providers].map((provider) => (
              <button
                key={provider.id}
                type="button"
                aria-pressed={only === provider.id}
                // Typing goes on in the search field.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setOnly(provider.id)}
              >
                {provider.name}
              </button>
            ))}
          </div>
        ) : undefined}
      />
    </div>
  );
}
