/**
 * Ce que NeoHome sait de la course d'un volet, tiré de ce que le volet a vraiment dit (aucune durée inventée) :
 * - `live` : sa passerelle donne la position pendant le mouvement (relevés intermédiaires vus récemment) ;
 * - `travelS` : temps qu'il met pour une course complète, mesuré entre l'ordre et l'arrivée annoncée.
 * Et la forme de l'ouverture qu'il ferme (porte-fenêtre, fenêtre, petite fenêtre) pour le dessiner.
 */
export type CoverShape = "door" | "window" | "small";

export interface CoverTravel {
  travelS: number | null;
  live: boolean;
}

/** Une course « franche » (au moins 30 %) entre un ordre et l'arrivée, en moins de 150 s. */
const MIN_SPAN = 30;
const MAX_MS = 150_000;
/** En dessous, ce n'est pas un trajet mesuré : la passerelle a donné ordre et arrivée d'un coup (télécommande). */
const MIN_MS = 3_000;

export function coverTravel(position: Array<[number, number]>, target: Array<[number, number]>): CoverTravel {
  const perFull: number[] = [];
  let live = false;
  for (const [t0, goal] of target) {
    const before = lastBefore(position, t0);
    if (before === null || Math.abs(goal - before) < MIN_SPAN) continue;
    const arrival = position.find(([t, v]) => t >= t0 && v === goal && t - t0 <= MAX_MS);
    if (!arrival) continue;
    const between = position.filter(([t, v]) => t > t0 && t < arrival[0] && v !== before && v !== goal).length;
    if (between >= 2) live = true;
    const ms = arrival[0] - t0;
    if (ms >= MIN_MS) perFull.push((ms / 1000) * (100 / Math.abs(goal - before)));
  }
  if (!perFull.length) return { travelS: null, live };
  perFull.sort((a, b) => a - b);
  const mid = perFull.length >> 1;
  const median = perFull.length % 2 ? perFull[mid]! : (perFull[mid - 1]! + perFull[mid]!) / 2;
  return { travelS: Math.round(median), live };
}

function lastBefore(points: Array<[number, number]>, t: number): number | null {
  let v: number | null = null;
  for (const [pt, pv] of points) {
    if (pt >= t) break;
    v = pv;
  }
  return v;
}

/** Forme choisie, sinon devinée d'après le nom du volet et de sa pièce. */
export function coverShape(name: string, room: string, chosen?: CoverShape | null): CoverShape {
  if (chosen) return chosen;
  const s = `${name} ${room}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (/porte[- ]?fenetre|baie|coulissant|portefenetre/.test(s)) return "door";
  if (/\b(wc|toilettes?|lucarne|vasistas|oeil[- ]de[- ]boeuf|petite?)\b/.test(s)) return "small";
  return "window";
}

/**
 * Le volet bouge-t-il, et dans quel sens ? Ce qu'il annonce d'abord ; à défaut, un ordre récent pas encore
 * atteint (beaucoup de passerelles disent « arrêté » jusqu'à l'arrivée).
 */
export function coverMotion(readings: Record<string, unknown>, readingsAt: Record<string, number>, now: number): "opening" | "closing" | null {
  if (readings.moving === "opening" || readings.moving === "closing") return readings.moving;
  const p = readings.position;
  const t = readings.positionTarget;
  const at = readingsAt.positionTarget;
  if (typeof p !== "number" || typeof t !== "number" || typeof at !== "number") return null;
  if (Math.round(p) === Math.round(t) || now - at > 120_000) return null;
  return t > p ? "opening" : "closing";
}

/**
 * Hauteur de l'ouverture, de 0 à 100 % de la plus haute de la maison : les moteurs
 * tournent tous à la même vitesse, donc plus la course est longue, plus la fenêtre est haute.
 * Ordre de priorité : forme choisie à la main, puis « même taille que tel volet » (moteur à reprendre en
 * SAV, par exemple), puis nom explicite (porte-fenêtre, WC), puis temps de course mesuré, sinon fenêtre.
 */
export const SHAPE_HEIGHT: Record<CoverShape, number> = { door: 100, window: 68, small: 32 };

export interface CoverSizeInput {
  id: string;
  name: string;
  room: string;
  opening?: CoverShape;
  coverLike?: string;
  travelS: number | null;
}

export interface CoverSize {
  shape: CoverShape;
  /** Hauteur dessinée, en % de la plus haute ouverture de la maison. */
  heightPct: number;
  /** D'où vient la taille : « set » (choisie), « like » (copiée sur un autre volet), « name », « measured », « default ». */
  from: "set" | "like" | "name" | "measured" | "default";
}

export function coverSizes(covers: CoverSizeInput[]): Map<string, CoverSize> {
  const byId = new Map(covers.map((c) => [c.id, c]));
  // Référence : la course la plus longue parmi les volets mesurés qui ne copient pas un autre volet.
  const measured = covers.filter((c) => c.travelS !== null && !c.opening && !c.coverLike).map((c) => c.travelS!);
  const longest = measured.length ? Math.max(...measured) : null;
  const sizeOf = (c: CoverSizeInput, depth = 0): CoverSize => {
    if (c.opening) return { shape: c.opening, heightPct: SHAPE_HEIGHT[c.opening], from: "set" };
    const twin = c.coverLike ? byId.get(c.coverLike) : undefined;
    if (twin && twin.id !== c.id && depth < 3) return { ...sizeOf(twin, depth + 1), from: "like" };
    const named = coverShape(c.name, c.room);
    if (named !== "window") return { shape: named, heightPct: SHAPE_HEIGHT[named], from: "name" };
    if (c.travelS !== null && longest) {
      const heightPct = Math.max(20, Math.min(100, Math.round((c.travelS / longest) * 100)));
      return { shape: heightPct >= 88 ? "door" : heightPct <= 40 ? "small" : "window", heightPct, from: "measured" };
    }
    return { shape: "window", heightPct: SHAPE_HEIGHT.window, from: "default" };
  };
  return new Map(covers.map((c) => [c.id, sizeOf(c)]));
}
