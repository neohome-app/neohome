import { tr } from "./i18n.js";
/**
 * Thèmes de NeoHome : le cadre (fonds, encre, traits) change, jamais les couleurs qui ont un sens
 * (braise = chauffe, glacier = froid, mousse = tout va bien, ambre = attention, rouge = alerte).
 * Chaque thème a sa version claire et sa version sombre ; « Pierre » est celui d'origine (app.css).
 */
export interface Palette {
  bg: string;
  bg2: string;
  panel: string;
  panel2: string;
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  line2: string;
}
export interface ThemeDef {
  id: string;
  label: string;
  light: Palette;
  dark: Palette;
}

export const THEMES: ThemeDef[] = [
  {
    id: "pierre",
    label: tr("Pierre"),
    light: { bg: "#f3f5f8", bg2: "#e9edf2", panel: "#ffffff", panel2: "#f7f9fb", ink: "#1b2430", ink2: "#4c5766", ink3: "#8a94a2", line: "#dde3ea", line2: "#c9d1db" },
    dark: { bg: "#0f151d", bg2: "#141c26", panel: "#18212c", panel2: "#1d2733", ink: "#eef2f6", ink2: "#aab4c1", ink3: "#6f7b8a", line: "#253140", line2: "#324152" },
  },
  {
    id: "nuit",
    label: tr("Nuit"),
    light: { bg: "#fafafa", bg2: "#f0f0f1", panel: "#ffffff", panel2: "#f6f6f7", ink: "#111113", ink2: "#4a4a52", ink3: "#8b8b95", line: "#e4e4e7", line2: "#d1d1d6" },
    dark: { bg: "#000000", bg2: "#0a0a0b", panel: "#111113", panel2: "#18181b", ink: "#f4f4f5", ink2: "#a8a8b0", ink3: "#6e6e78", line: "#232327", line2: "#34343a" },
  },
  {
    id: "granit",
    label: tr("Granit"),
    light: { bg: "#f4f2ef", bg2: "#eae7e2", panel: "#ffffff", panel2: "#f9f7f4", ink: "#24211d", ink2: "#575147", ink3: "#8f887c", line: "#e2ddd5", line2: "#cfc8bd" },
    dark: { bg: "#161514", bg2: "#1c1b19", panel: "#22201e", panel2: "#292724", ink: "#f1efec", ink2: "#b5b0a8", ink3: "#7d776e", line: "#33302c", line2: "#45413b" },
  },
  {
    id: "foret",
    label: tr("Forêt"),
    light: { bg: "#f1f6f3", bg2: "#e5eee9", panel: "#ffffff", panel2: "#f6faf8", ink: "#17261f", ink2: "#48594f", ink3: "#839388", line: "#d8e4dd", line2: "#c2d3c9" },
    dark: { bg: "#0c1512", bg2: "#111c18", panel: "#15231e", panel2: "#1a2a24", ink: "#ebf3ef", ink2: "#a5b8af", ink3: "#6c8077", line: "#21342c", line2: "#2e463c" },
  },
  {
    id: "ocean",
    label: tr("Océan"),
    light: { bg: "#eff5fb", bg2: "#e2ecf6", panel: "#ffffff", panel2: "#f5f9fd", ink: "#14263a", ink2: "#44586e", ink3: "#7f93a8", line: "#d6e2ee", line2: "#bfd0e1" },
    dark: { bg: "#0a1420", bg2: "#0e1b2b", panel: "#122335", panel2: "#172b40", ink: "#e9f1f9", ink2: "#a3b6ca", ink3: "#68809a", line: "#1e3349", line2: "#2a4561" },
  },
  {
    id: "bruyere",
    label: tr("Bruyère"),
    light: { bg: "#f5f3fa", bg2: "#ebe7f3", panel: "#ffffff", panel2: "#f9f8fc", ink: "#221c33", ink2: "#534b69", ink3: "#8c85a0", line: "#e0dbec", line2: "#cdc5de" },
    dark: { bg: "#14111d", bg2: "#1a1626", panel: "#201b2e", panel2: "#272136", ink: "#f0edf7", ink2: "#b1a9c6", ink3: "#776f8e", line: "#2e2742", line2: "#3e3557" },
  },
  {
    id: "sable",
    label: tr("Sable"),
    light: { bg: "#f7f1e6", bg2: "#eee5d5", panel: "#fffaf1", panel2: "#faf3e6", ink: "#2e2414", ink2: "#5f5138", ink3: "#968568", line: "#e6dac4", line2: "#d4c5a9" },
    dark: { bg: "#1a1510", bg2: "#211b14", panel: "#282018", panel2: "#30271d", ink: "#f5eee3", ink2: "#c2b39d", ink3: "#8a7a64", line: "#3a2f22", line2: "#4e4030" },
  },
];

/**
 * Couleurs d'accentuation : boutons choisis, onglet actif, pastilles. Ni vert, ni ambre, ni rouge :
 * ces teintes disent déjà « tout va bien », « attention » et « alerte ».
 */
export const ACCENTS: Array<{ id: string; label: string; color: string }> = [
  { id: "braise", label: tr("Braise"), color: "#ff6b2c" },
  { id: "corail", label: tr("Corail"), color: "#f0624d" },
  { id: "rose", label: tr("Rose"), color: "#d6409f" },
  { id: "violet", label: tr("Violet"), color: "#8b5cf6" },
  { id: "bleu", label: tr("Bleu"), color: "#3b82f6" },
  { id: "turquoise", label: tr("Turquoise"), color: "#0e9aa7" },
  { id: "ardoise", label: tr("Ardoise"), color: "#64748b" },
];

export const DEFAULT_THEME = "pierre";
export const DEFAULT_ACCENT = "braise";
export const themeById = (id: string): ThemeDef => THEMES.find((t) => t.id === id) ?? THEMES[0]!;
export const accentById = (id: string) => ACCENTS.find((a) => a.id === id) ?? ACCENTS[0]!;

/** Contraste WCAG entre deux couleurs « #rrggbb » (1 à 21). */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/**
 * Ambiances du fond « verre » : trois lueurs d'aurore derrière les cartes translucides, et la lueur
 * des éléments vifs. Le bleu nuit est celui d'origine.
 */
export interface Ambiance {
  id: string;
  label: string;
  /** Trois lueurs « r g b » et leur opacité en sombre. */
  aura: [string, string, string];
  alpha: [number, number, number];
  glow: string;
  /** Fond sous les lueurs, en sombre et en clair. */
  dark: string;
  light: string;
}
export const AMBIANCES: Ambiance[] = [
  { id: "bleu-nuit", label: tr("Bleu nuit"), aura: ["50 100 220", "110 80 220", "40 140 220"], alpha: [0.45, 0.32, 0.3], glow: "#8ec5ff", dark: "#07090f", light: "#eaf0fa" },
  { id: "bleu-glacier", label: tr("Bleu glacier"), aura: ["70 170 230", "120 200 255", "40 120 200"], alpha: [0.42, 0.3, 0.3], glow: "#a8e4ff", dark: "#060b10", light: "#e8f3fa" },
  { id: "aurore-verte", label: tr("Aurore verte"), aura: ["40 160 110", "30 120 140", "60 170 120"], alpha: [0.45, 0.35, 0.3], glow: "#7de8b4", dark: "#060c0a", light: "#e9f5f0" },
  { id: "violet", label: tr("Violet"), aura: ["140 60 220", "220 70 160", "110 60 220"], alpha: [0.45, 0.32, 0.3], glow: "#d0a8ff", dark: "#0a0710", light: "#f2ecfa" },
  { id: "ambre", label: tr("Ambre"), aura: ["220 120 40", "200 70 50", "230 150 60"], alpha: [0.42, 0.3, 0.3], glow: "#ffc27a", dark: "#0e0906", light: "#faf1e8" },
  { id: "graphite", label: tr("Graphite"), aura: ["140 150 165", "110 120 135", "150 160 175"], alpha: [0.28, 0.22, 0.2], glow: "#e6ebf2", dark: "#08090b", light: "#eef0f3" },
];
export const DEFAULT_AMBIANCE = "bleu-nuit";
export const ambianceById = (id: string) => AMBIANCES.find((a) => a.id === id) ?? AMBIANCES[0]!;
/** Les trois lueurs en dégradés CSS (plus douces en clair). */
export function auroraLayers(a: Ambiance, dark: boolean): string {
  const k = dark ? 1 : 0.55;
  const g = (i: 0 | 1 | 2) => `rgb(${a.aura[i]} / ${Math.round(a.alpha[i] * k * 100)}%)`;
  return `radial-gradient(60% 50% at 20% 12%, ${g(0)}, transparent 70%), radial-gradient(50% 45% at 85% 22%, ${g(1)}, transparent 70%), radial-gradient(70% 50% at 55% 108%, ${g(2)}, transparent 70%)`;
}
