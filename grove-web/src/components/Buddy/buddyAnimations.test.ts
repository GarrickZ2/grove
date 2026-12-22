import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// These stylesheets load together, and the last animation of a name wins everywhere.
it("never gives two different Buddy animations one name", () => {
  const root = "src/components/Buddy";
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const file of (readdirSync(root, { recursive: true }) as string[]).filter((name) => name.endsWith(".css"))) {
    for (const [, name, frames] of readFileSync(`${root}/${file}`, "utf8").matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)) {
      const steps = frames.replace(/\s/g, "");
      if (seen.has(name) && seen.get(name) !== steps) clashes.push(name);
      seen.set(name, steps);
    }
  }
  expect(seen.size).toBeGreaterThan(10);
  expect(clashes).toEqual([]);
});
