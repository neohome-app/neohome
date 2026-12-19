import { tr } from "./i18n.js";
/** Ce qu'il faut d'un appareil pour en parler (voir `Glance` dans types.ts). */
type Lit = { icon: string; on: boolean | null; offline: boolean; steady?: boolean };

/** Nom raccourci pour un bouton : « Prise bureau » → « bureau », « Lampe télé » reste tel quel. */
export const shortName = (n: string) => n.replace(/^prise\s+/i, "");

/** Lumière ou prise qu'on allume et qu'on éteint (pas la prise de la chaudière, toujours sous tension). */
export const switchable = (g: Lit) => (g.icon === "light" || g.icon === "plug") && !g.offline && !g.steady;

/** Ce qui est allumé dans la pièce (lumières et prises), en une phrase. */
export function litSummary(glance: Lit[]): string | null {
  const things = glance.filter(switchable);
  if (!things.length) return null;
  const lights = things.filter((g) => g.icon === "light" && g.on).length;
  const plugs = things.filter((g) => g.icon === "plug" && g.on).length;
  if (!lights && !plugs) return tr("Tout est éteint");
  const parts: string[] = [];
  if (lights) parts.push(tr("{lights} lumière{v}", { lights, v: lights > 1 ? "s" : "" }));
  if (plugs) parts.push(tr("{plugs} prise{v}", { plugs, v: plugs > 1 ? "s" : "" }));
  const n = lights + plugs;
  return tr("{v} allumée{v2}", { v: parts.join(" et "), v2: n > 1 ? "s" : "" });
}
