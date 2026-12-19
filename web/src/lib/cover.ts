import { tr } from "./i18n";
/** Ce que NeoHome sait d'un volet, tiré de ses lectures : position (0 = fermé, 100 = ouvert) et mouvement. */
export interface CoverState {
  position: number | null;
  target: number | null;
  moving: "opening" | "closing" | "stopped" | null;
  /** Une phrase courte pour dire où il en est. */
  label: string;
}

const pct = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : null);

/**
 * `at` : heure de chaque lecture. Beaucoup de passerelles (l'iDiamant) disent « arrêté » jusqu'à l'arrivée :
 * un ordre de moins de 2 minutes pas encore atteint veut dire qu'il est en route.
 */
export function coverState(r: Record<string, unknown>, at: Record<string, number> = {}, now = Date.now()): CoverState {
  const position = pct(r.position);
  const target = pct(r.positionTarget);
  let moving: CoverState["moving"] = r.moving === "opening" || r.moving === "closing" || r.moving === "stopped" ? r.moving : null;
  const ordered = typeof at.positionTarget === "number" && now - at.positionTarget < 120_000;
  // Volet qui n'annonce pas son mouvement : un ordre pas encore atteint en tient lieu.
  if ((moving === null || (moving === "stopped" && ordered)) && position !== null && target !== null && target !== position) moving = target > position ? "opening" : "closing";
  const goal = target !== null && target !== position && target > 0 && target < 100 ? tr(" jusqu'à {target} %", { target }) : "";
  const label = moving === "opening" ? tr("En montée{goal}…", { goal }) : moving === "closing" ? tr("En descente{goal}…", { goal }) : position === null ? tr("Position inconnue") : position === 0 ? tr("Volet baissé") : position === 100 ? tr("Volet levé") : tr("Entrouvert");
  return { position, target, moving, label };
}

/** En quelques mots, pour une liste : « ouvert », « fermé », « ouvert à 40 % ». */
export function coverSummary(r: Record<string, unknown>): string {
  const s = coverState(r);
  if (s.moving === "opening") return tr("en montée");
  if (s.moving === "closing") return tr("en descente");
  return s.position === null ? "" : s.position === 0 ? tr("fermé") : s.position === 100 ? tr("ouvert") : tr("ouvert à {position} %", { position: s.position });
}

/**
 * Le dessin d'une ouverture sur une grille de 64 × 64 : cadre (coffre compris), coffre, vitre où descend le
 * tablier, appui (seuil pour une porte-fenêtre), montant central, traverse, poignée. La hauteur de la vitre
 * suit la hauteur réelle de l'ouverture (`heightPct`, relative à la plus haute de la maison : les moteurs
 * tournent tous à la même vitesse, la course la plus longue est la fenêtre la plus haute).
 */
export interface ShapeGeometry {
  frame: { x: number; y: number; w: number; h: number };
  box: number;
  glass: { x: number; y: number; w: number; h: number };
  sill: { x: number; y: number; w: number; h: number };
  mullion: boolean;
  transom: boolean;
  handle: boolean;
}

/** Hauteur par défaut de chaque forme, comme le serveur (porte-fenêtre = la plus haute). */
export const SHAPE_HEIGHT = { door: 100, window: 68, small: 32 } as const;

export function geometryOf(shape: "door" | "window" | "small", heightPct?: number | null): ShapeGeometry {
  const h = Math.min(100, Math.max(20, heightPct ?? SHAPE_HEIGHT[shape])) / 100;
  const gh = Math.round((12 + 36 * h) * 10) / 10;
  const gw = shape === "door" ? 24 : shape === "small" ? 22 : 36;
  const margin = shape === "small" ? 3 : 4;
  const box = shape === "small" ? 7 : shape === "door" ? 9 : 10;
  const total = box + gh + 2 + 3;
  const fy = Math.round(((64 - total) / 2) * 10) / 10;
  const gx = 32 - gw / 2;
  const frame = { x: gx - margin, y: fy, w: gw + 2 * margin, h: box + gh + 2 };
  const sill = shape === "door" ? { x: frame.x - 5, y: fy + box + gh + 1, w: frame.w + 10, h: 2.6 } : { x: frame.x - 2, y: fy + box + gh + 1, w: frame.w + 4, h: 3 };
  return { frame, box, glass: { x: gx, y: fy + box, w: gw, h: gh }, sill, mullion: shape !== "small", transom: shape === "window" && gh > 26, handle: shape === "door" };
}

/** Forme d'un volet : celle que donne le serveur, sinon devinée d'après son nom (comme le serveur). */
export function shapeOf(d: { name: string; room: string; opening?: "door" | "window" | "small"; cover?: { shape: "door" | "window" | "small" } }): "door" | "window" | "small" {
  if (d.cover?.shape) return d.cover.shape;
  if (d.opening) return d.opening;
  const s = `${d.name} ${d.room}`.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/porte[- ]?fenetre|baie|coulissant/.test(s)) return "door";
  if (/\b(wc|toilettes?|lucarne|vasistas|petite?)\b/.test(s)) return "small";
  return "window";
}
