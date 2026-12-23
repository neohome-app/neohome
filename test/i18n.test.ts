// Chaque texte passé à tr("…") dans l'interface doit avoir sa traduction
// anglaise et allemande (ou être listé comme identique : marques, unités…).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(__dirname, "..", "web", "src");
const read = (f: string) => JSON.parse(readFileSync(join(dir, "i18n", f), "utf8"));
const en: Record<string, string> = read("en.json");
const de: Record<string, string> = read("de.json");
const es: Record<string, string> = read("es.json");
const same: { en: string[]; de: string[]; es: string[] } = read("identiques.json");

function files(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? files(p) : /\.(svelte|ts)$/.test(n) ? [p] : [];
  });
}

function keys(): Set<string> {
  const out = new Set<string>();
  const re = /\btr\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
  for (const f of files(dir)) {
    for (const m of readFileSync(f, "utf8").matchAll(re)) {
      const lit = m[1]!;
      out.add(lit.startsWith('"') ? JSON.parse(lit) : JSON.parse('"' + lit.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"'));
    }
  }
  return out;
}

describe("traductions", () => {
  const all = keys();
  it("trouve les textes de l'interface", () => {
    expect(all.size).toBeGreaterThan(1000);
  });
  for (const [lang, dict] of [["en", en], ["de", de], ["es", es]] as const) {
    it(`tout est traduit en ${lang}`, () => {
      const ok = new Set(same[lang]);
      const missing = [...all].filter((k) => !(k in dict) && !ok.has(k));
      expect(missing).toEqual([]);
    });
    it(`les {variables} sont conservées en ${lang}`, () => {
      const vars = (s: string) => (s.replace(/\{(\w+)\?[^}]*\}/g, "{$1}").match(/\{\w+\}/g) ?? []).sort().join(",");
      const bad = Object.entries(dict).filter(([fr, t]) => vars(fr) !== vars(t)).map(([fr]) => fr);
      expect(bad).toEqual([]);
    });
  }
});
