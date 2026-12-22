const HUES: Array<[string, string]> = [
  ["#f9a8d4", "#9d174d"], ["#93c5fd", "#1e40af"], ["#86efac", "#166534"], ["#fdba74", "#c2410c"],
  ["#c4b5fd", "#5b21b6"], ["#5eead4", "#0f766e"], ["#fcd34d", "#b45309"], ["#a5b4fc", "#4338ca"],
];

/** Stable identity tint from the name: decoration only, carries no data. */
export function identityHue(name: string): { from: string; to: string } {
  let hash = 0;
  for (let index = 0; index < name.length; index++) hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  const [from, to] = HUES[hash % HUES.length];
  return { from, to };
}
