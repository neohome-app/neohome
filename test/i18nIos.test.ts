// Chaque texte passé à tr("…") dans l'appli iPhone a sa traduction anglaise, allemande et espagnole : dans les
// dictionnaires du site (embarqués dans l'appli), dans ceux de l'appli, ou dans la liste des identiques.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const app = join(root, "ios", "NeoHome");
const json = (...p: string[]) => JSON.parse(readFileSync(join(...p), "utf8"));
const web = join(root, "web", "src", "i18n");
const same: Record<string, string[]> = json(web, "identiques.json");

/** Lit un littéral Swift à partir de son guillemet : la clé (« Consigne {n} »), la fin, et les littéraux imbriqués. */
function literal(src: string, start: number, found: (at: number, key: string, end: number) => void): number {
  let i = start + 1;
  let key = "";
  let holes = 0;
  while (src[i] !== '"') {
    if (src[i] === "\\" && src[i + 1] === "(") {
      let depth = 1;
      i += 2;
      while (depth) {
        if (src[i] === '"') {
          i = literal(src, i, found);
          continue;
        }
        if (src[i] === "(") depth++;
        if (src[i] === ")") depth--;
        i++;
      }
      holes++;
      key += holes === 1 ? "{n}" : `{n${holes}}`;
    } else if (src[i] === "\\") {
      const c = src[i + 1]!;
      if (c === "u") {
        const end = src.indexOf("}", i);
        key += String.fromCodePoint(parseInt(src.slice(i + 3, end), 16));
        i = end + 1;
      } else {
        key += c === "n" ? "\n" : c;
        i += 2;
      }
    } else key += src[i++];
  }
  found(start, key, i + 1);
  return i + 1;
}

function keys(): Set<string> {
  const out = new Set<string>();
  for (const f of readdirSync(app).filter((n) => n.endsWith(".swift") && n !== "L10n.swift")) {
    const src = readFileSync(join(app, f), "utf8");
    for (let i = 0; i < src.length; ) {
      if (src.startsWith("//", i)) i = src.indexOf("\n", i) + 1 || src.length;
      else if (src.startsWith('"""', i)) i = src.indexOf('"""', i + 3) + 3;
      else if (src[i] === '"')
        i = literal(src, i, (at, key, end) => {
          if (!/(^|\W)tr\($/.test(src.slice(Math.max(0, at - 4), at))) return;
          const context = /^, "([^"]+)"\)/.exec(src.slice(end, end + 40))?.[1];
          out.add(context ? `${key} [${context}]` : key);
        });
      else i++;
    }
  }
  return out;
}

describe("traductions de l'appli iPhone", () => {
  const all = keys();
  it("trouve les textes de l'appli", () => {
    expect(all.size).toBeGreaterThan(1400);
  });
  for (const lang of ["en", "de", "es"]) {
    const site: Record<string, string> = json(web, `${lang}.json`);
    const own: Record<string, string> = json(app, "i18n", `ios-${lang}.json`);
    it(`tout est traduit en ${lang}`, () => {
      const ok = new Set(same[lang]);
      expect([...all].filter((k) => !own[k] && !site[k] && !ok.has(k))).toEqual([]);
    });
    it(`les valeurs sont conservées en ${lang}, et rien ne traîne`, () => {
      const vars = (s: string) => (s.replace(/\{(\w+)\?[^}]*\}/g, "{$1}").match(/\{\w+\}/g) ?? []).sort().join(",");
      expect(Object.entries(own).filter(([fr, t]) => vars(fr) !== vars(t)).map(([fr]) => fr)).toEqual([]);
      expect(Object.keys(own).filter((k) => !all.has(k))).toEqual([]);
    });
  }
});
