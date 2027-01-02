import type { AudioSettings } from "./types";

export type SettingsScope = "global" | "project";

/** A word as the user writes it, and the ways it gets misheard. */
export interface VocabularyTerm {
  term: string;
  heard: string[];
}

// Stored as two lists: the terms, and one "from → to" rule per misheard form.
const KEYS = {
  global: { terms: "preferredTermsGlobal", rules: "replacementsGlobal", avoided: "forbiddenTermsGlobal" },
  project: { terms: "preferredTermsProject", rules: "replacementsProject", avoided: "forbiddenTermsProject" },
} as const;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "Grow, Groove、格罗夫" → its forms, each once. */
export function splitForms(draft: string): string[] {
  return [...new Set(draft.split(/[,，、;；]/).map((form) => form.trim()).filter(Boolean))];
}

export function vocabularyTerms(audio: AudioSettings, scope: SettingsScope): VocabularyTerm[] {
  const { terms, rules } = KEYS[scope];
  const heard = new Map<string, string[]>(audio[terms].map((term) => [term, []]));
  for (const { from, to } of audio[rules]) {
    const forms = heard.get(to);
    if (!forms) heard.set(to, [from]);
    else if (!forms.includes(from)) forms.push(from);
  }
  return [...heard].map(([term, forms]) => ({ term, heard: forms }));
}

/** Adds a term, or more forms to one that is there. A form belongs to one term: the last one given it. */
export function addTerm(audio: AudioSettings, scope: SettingsScope, term: string, heard: string[]): AudioSettings {
  const { terms, rules } = KEYS[scope];
  // Replacing a word by itself says nothing; another casing does.
  const forms = heard.filter((form) => form !== term);
  return {
    ...audio,
    [terms]: audio[terms].includes(term) ? audio[terms] : [term, ...audio[terms]],
    [rules]: [
      ...audio[rules].filter(({ from }) => !forms.some((form) => same(form, from))),
      ...forms.map((from) => ({ from, to: term })),
    ],
  };
}

export function removeTerm(audio: AudioSettings, scope: SettingsScope, term: string): AudioSettings {
  const { terms, rules } = KEYS[scope];
  return {
    ...audio,
    [terms]: audio[terms].filter((item) => item !== term),
    [rules]: audio[rules].filter(({ to }) => to !== term),
  };
}

export function removeHeard(audio: AudioSettings, scope: SettingsScope, term: string, form: string): AudioSettings {
  const { terms, rules } = KEYS[scope];
  return {
    ...audio,
    // The term stays, also one that so far only existed as a rule.
    [terms]: audio[terms].includes(term) ? audio[terms] : [...audio[terms], term],
    [rules]: audio[rules].filter(({ from, to }) => !(to === term && from === form)),
  };
}

export const avoidedWords = (audio: AudioSettings, scope: SettingsScope): string[] => audio[KEYS[scope].avoided];

export function withAvoided(audio: AudioSettings, scope: SettingsScope, change: (words: string[]) => string[]): AudioSettings {
  const key = KEYS[scope].avoided;
  return { ...audio, [key]: change(audio[key]) };
}
