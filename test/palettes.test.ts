import { describe, expect, it } from "vitest";
import { ACCENTS, THEMES, accentById, contrast, themeById } from "../web/src/lib/palettes.js";

describe("Thèmes et couleurs d'accentuation", () => {
  it("chaque thème reste lisible, en clair comme en sombre", () => {
    for (const t of THEMES) {
      for (const p of [t.light, t.dark]) {
        expect(contrast(p.ink, p.bg), `${t.id} encre / fond`).toBeGreaterThanOrEqual(11);
        expect(contrast(p.ink, p.panel2), `${t.id} encre / carte`).toBeGreaterThanOrEqual(10);
        expect(contrast(p.ink2, p.panel2), `${t.id} texte secondaire / carte`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.ink3, p.panel), `${t.id} texte discret / carte`).toBeGreaterThanOrEqual(2.8);
      }
    }
  });

  it("identifiants uniques, valeurs par défaut pour un identifiant inconnu", () => {
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length);
    expect(new Set(ACCENTS.map((a) => a.id)).size).toBe(ACCENTS.length);
    expect(themeById("inconnu").id).toBe("pierre");
    expect(themeById("aubrac").id).toBe("pierre"); // ancien nom du thème d'origine
    expect(accentById("inconnu").id).toBe("braise");
    for (const a of ACCENTS) expect(a.color).toMatch(/^#[0-9a-f]{6}$/);
  });
});
