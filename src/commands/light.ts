import type { LightValue } from "./types.js";

const NAMED: Array<[string, string]> = [
  ["#ff0000", "rouge"],
  ["#ff7a00", "orange"],
  ["#ffd000", "jaune"],
  ["#00c853", "vert"],
  ["#00c8ff", "turquoise"],
  ["#0050ff", "bleu"],
  ["#8a2be2", "violet"],
  ["#ff2d95", "rose"],
  ["#ffffff", "blanc"],
];

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** Nom courant de la couleur la plus proche (« orange », « bleu »…), pour les textes. */
export function colorName(hex: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const [r, g, b] = rgb(hex.toLowerCase());
  let best = NAMED[0]!;
  let dist = Infinity;
  for (const n of NAMED) {
    const [nr, ng, nb] = rgb(n[0]);
    const d = (r - nr) ** 2 + (g - ng) ** 2 + (b - nb) ** 2;
    if (d < dist) {
      dist = d;
      best = n;
    }
  }
  return best[1];
}

export const whiteName = (kelvin: number) => (kelvin <= 3000 ? "blanc chaud" : kelvin < 5000 ? "blanc neutre" : "blanc froid");

/** « éteinte », « 40 % · orange », « 80 % · blanc chaud »… pour le fil d'activité et les scénarios. */
export function lightText(value: unknown): string {
  const v = (value && typeof value === "object" ? value : {}) as LightValue;
  if (v.on === false) return "éteinte";
  const parts: string[] = [];
  if (typeof v.brightness === "number") parts.push(`${Math.round(v.brightness)} %`);
  if (typeof v.kelvin === "number") parts.push(whiteName(v.kelvin));
  if (typeof v.color === "string") parts.push(colorName(v.color));
  return parts.length ? parts.join(" · ") : "allumée";
}

/** « fermé », « ouvert », « ouvert à 40 % », « arrêté »… pour le fil d'activité et les scénarios. */
export function coverText(value: unknown): string {
  const v = (value && typeof value === "object" ? value : {}) as { position?: unknown; stop?: unknown };
  if (v.stop === true) return "arrêté";
  if (typeof v.position !== "number") return "manœuvré";
  const p = Math.round(v.position);
  return p <= 0 ? "fermé" : p >= 100 ? "ouvert" : `ouvert à ${p} %`;
}
