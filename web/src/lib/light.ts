import { tr } from "./i18n.js";
/** Réglage d'une lumière, tel que l'attend `/api/devices/:id/command` (`action: "light"`). */
export interface LightValue {
  on?: boolean;
  brightness?: number;
  kelvin?: number;
  color?: string;
}

export interface LightCaps {
  brightness: boolean;
  kelvin?: { min: number; max: number };
  color: boolean;
}

/** Les blancs proposés, du plus chaud au plus froid. */
export const WHITES: Array<{ kelvin: number; label: string }> = [
  { kelvin: 2200, label: tr("Bougie") },
  { kelvin: 2700, label: tr("Chaud") },
  { kelvin: 3400, label: tr("Doux") },
  { kelvin: 4200, label: tr("Neutre") },
  { kelvin: 5200, label: tr("Jour") },
  { kelvin: 6500, label: tr("Froid") },
];

/** La palette : des couleurs franches que les ampoules RVB rendent bien. */
export const COLORS: Array<{ hex: string; label: string }> = [
  { hex: "#ff0000", label: tr("Rouge") },
  { hex: "#ff7a00", label: tr("Orange") },
  { hex: "#ffd000", label: tr("Jaune") },
  { hex: "#00c853", label: tr("Vert") },
  { hex: "#00c8ff", label: tr("Turquoise") },
  { hex: "#0050ff", label: tr("Bleu") },
  { hex: "#8a2be2", label: tr("Violet") },
  { hex: "#ff2d95", label: tr("Rose") },
];

/** Blancs réglables sur cet appareil : ceux de la liste qui tombent dans sa plage, bornes comprises. */
export function whitesFor(range: { min: number; max: number } | undefined): Array<{ kelvin: number; label: string }> {
  if (!range) return [];
  const inside = WHITES.filter((w) => w.kelvin >= range.min && w.kelvin <= range.max);
  if (!inside.some((w) => w.kelvin === range.min) && (inside[0]?.kelvin ?? Infinity) - range.min > 300) inside.unshift({ kelvin: range.min, label: nameOfWhite(range.min) });
  if (!inside.some((w) => w.kelvin === range.max) && range.max - (inside.at(-1)?.kelvin ?? -Infinity) > 300) inside.push({ kelvin: range.max, label: nameOfWhite(range.max) });
  return inside;
}

export const nameOfWhite = (kelvin: number) => WHITES.reduce((best, w) => (Math.abs(w.kelvin - kelvin) < Math.abs(best.kelvin - kelvin) ? w : best)).label;

/**
 * Teinte d'écran évoquant un blanc donné en kelvins (pour les pastilles) : la couleur du corps noir,
 * adoucie vers le blanc, sinon un « blanc chaud » ressort orange vif à l'écran.
 */
export function kelvinToCss(kelvin: number): string {
  const t = Math.min(40000, Math.max(1000, kelvin)) / 100;
  const clamp = (v: number) => Math.round(255 - (255 - Math.min(255, Math.max(0, v))) * 0.55);
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return `rgb(${clamp(r)} ${clamp(g)} ${clamp(b)})`;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/** Nom courant de la couleur la plus proche de la palette. */
export function nameOfColor(hex: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const [r, g, b] = rgb(hex);
  if (r > 235 && g > 235 && b > 235) return tr("Blanc");
  let best = COLORS[0]!;
  let dist = Infinity;
  for (const c of COLORS) {
    const [cr, cg, cb] = rgb(c.hex);
    const d = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
    if (d < dist) {
      dist = d;
      best = c;
    }
  }
  return best.label;
}

/** L'état d'une lumière lu dans ses relevés : ce qui est allumé, à quelle luminosité, de quelle teinte. */
export function lightState(readings: Record<string, unknown>): { on: boolean | null; brightness: number | null; mode: "white" | "color" | "scene" | null; kelvin: number | null; color: string | null; css: string } {
  const on = typeof readings.on === "boolean" ? readings.on : null;
  const brightness = typeof readings.brightness === "number" ? readings.brightness : null;
  const kelvin = typeof readings.colorTemp === "number" ? readings.colorTemp : null;
  const color = typeof readings.color === "string" && /^#[0-9a-f]{6}$/i.test(readings.color) ? readings.color : null;
  const raw = readings.lightMode;
  const mode = raw === "white" || raw === "color" || raw === "scene" ? raw : kelvin !== null ? "white" : color !== null ? "color" : null;
  const css = mode === "color" && color ? color : mode === "white" && kelvin ? kelvinToCss(kelvin) : kelvinToCss(3000);
  return { on, brightness, mode, kelvin, color, css };
}

/** « Éteinte », « Allumée · 40 % · Orange », « Allumée · 80 % · Chaud »… */
export function lightSummary(readings: Record<string, unknown>): string {
  const s = lightState(readings);
  if (s.on === null) return tr("État inconnu");
  if (!s.on) return tr("Éteinte");
  const tint = s.mode === "color" && s.color ? nameOfColor(s.color) : s.mode === "white" && s.kelvin ? nameOfWhite(s.kelvin) : s.mode === "scene" ? tr("Scène") : null;
  return [tr("Allumée"), s.brightness !== null ? `${Math.round(s.brightness)} %` : null, tint].filter(Boolean).join(" · ");
}

/** Texte d'un réglage demandé (scénarios) : « éteindre », « 40 % · orange »… */
export function lightActionText(v: LightValue): string {
  if (v.on === false) return tr("éteindre");
  const parts = [typeof v.brightness === "number" ? `${Math.round(v.brightness)} %` : null, typeof v.kelvin === "number" ? tr("blanc {kelvin}", { kelvin: nameOfWhite(v.kelvin).toLowerCase() }) : null, typeof v.color === "string" ? nameOfColor(v.color).toLowerCase() : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : tr("allumer");
}
