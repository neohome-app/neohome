import { get, put } from "./api";
import { ACCENTS, AMBIANCES, DEFAULT_ACCENT, DEFAULT_AMBIANCE, DEFAULT_THEME, THEMES, accentById, ambianceById, auroraLayers, themeById, type Palette } from "./palettes";

/**
 * Apparence : clair / sombre / automatique (réglé par écran), un thème (le cadre : fonds, encre, traits)
 * et une couleur d'accentuation. Thème et accent suivent le compte : ils se retrouvent sur chaque écran.
 */
export type ThemeMode = "auto" | "light" | "dark";

function read<T extends string>(key: string, ok: (v: string) => boolean, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v && ok(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* stockage indisponible */
  }
}

export const theme = $state<{ mode: ThemeMode; palette: string; accent: string; ambiance: string; glass: boolean }>({
  mode: read<ThemeMode>("theme", (v) => v === "light" || v === "auto" || v === "dark", "dark"),
  palette: read("palette", (v) => THEMES.some((t) => t.id === v), DEFAULT_THEME),
  accent: read("accent", (v) => ACCENTS.some((a) => a.id === v), DEFAULT_ACCENT),
  ambiance: read("ambiance", (v) => AMBIANCES.some((a) => a.id === v), DEFAULT_AMBIANCE),
  glass: read("glass", (v) => v === "1" || v === "0", "1") === "1",
});

const systemDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
export const isDark = () => theme.mode === "dark" || (theme.mode === "auto" && systemDark());

const VARS: Array<[keyof Palette, string]> = [["bg", "--bg"], ["bg2", "--bg-2"], ["panel", "--panel"], ["panel2", "--panel-2"], ["ink", "--ink"], ["ink2", "--ink-2"], ["ink3", "--ink-3"], ["line", "--line"], ["line2", "--line-2"]];
const SOFTS = ["ember", "glacier", "moss", "amber", "alert"];

export function applyTheme() {
  const el = document.documentElement;
  if (theme.mode === "auto") el.removeAttribute("data-theme");
  else el.setAttribute("data-theme", theme.mode);

  // Thème d'origine : les couleurs d'app.css. Sinon, celles du thème, posées par-dessus.
  const dark = isDark();
  const def = themeById(theme.palette);
  const custom = def.id !== DEFAULT_THEME;
  const p = dark ? def.dark : def.light;
  for (const [key, name] of VARS) {
    if (custom) el.style.setProperty(name, p[key]);
    else el.style.removeProperty(name);
  }
  // Fonds doux des couleurs qui ont un sens : la même teinte, fondue dans la carte du thème.
  for (const c of SOFTS) {
    if (custom) el.style.setProperty(`--${c}-soft`, `color-mix(in srgb, var(--${c}) ${dark ? 18 : 14}%, var(--panel))`);
    else el.style.removeProperty(`--${c}-soft`);
  }
  const accent = accentById(theme.accent);
  if (accent.id === DEFAULT_ACCENT) {
    el.style.removeProperty("--accent");
    el.style.removeProperty("--accent-soft");
  } else {
    el.style.setProperty("--accent", accent.color);
    el.style.setProperty("--accent-soft", `color-mix(in srgb, ${accent.color} ${dark ? 20 : 15}%, var(--panel))`);
  }

  applyGlass(dark, p);

  // Barre du téléphone : la couleur de fond du thème affiché.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    const forDark = meta.getAttribute("media")?.includes("dark") ?? true;
    const shown = theme.mode === "auto" ? forDark : theme.mode === "dark";
    meta.setAttribute("content", theme.glass ? (shown ? ambianceById(theme.ambiance).dark : ambianceById(theme.ambiance).light) : (shown ? def.dark : def.light).bg);
  }
}

/**
 * Verre façon Apple : fond d'aurore, cartes translucides avec un reflet sur l'arête du haut.
 * Les fenêtres et menus gardent une couleur pleine (--panel-solid) pour rester lisibles.
 */
const GLASS_VARS = ["--panel", "--panel-2", "--bg", "--bg-2", "--line", "--line-2", "--shadow-1", "--shadow-2", "--panel-solid", "--aurora", "--glow"];
function applyGlass(dark: boolean, p: Palette) {
  const el = document.documentElement;
  el.classList.toggle("glass", theme.glass);
  if (!theme.glass) {
    // Sans verre : on retire ce que le verre a posé, puis on remet les couleurs du thème.
    for (const v of GLASS_VARS) el.style.removeProperty(v);
    const custom = themeById(theme.palette).id !== DEFAULT_THEME;
    for (const [key, name] of VARS) if (custom) el.style.setProperty(name, p[key]);
    return;
  }
  const a = ambianceById(theme.ambiance);
  const set = (k: string, v: string) => el.style.setProperty(k, v);
  set("--panel-solid", dark ? "#151b26" : "#ffffff");
  set("--aurora", auroraLayers(a, dark));
  set("--glow", a.glow);
  set("--bg", dark ? a.dark : a.light);
  if (dark) {
    set("--panel", "rgb(255 255 255 / 7%)");
    set("--panel-2", "rgb(255 255 255 / 10%)");
    set("--bg-2", "rgb(255 255 255 / 8%)");
    set("--line", "rgb(255 255 255 / 12%)");
    set("--line-2", "rgb(255 255 255 / 20%)");
    set("--shadow-1", "inset 0 1px 0 rgb(255 255 255 / 18%), 0 18px 40px rgb(0 0 0 / 30%)");
    set("--shadow-2", "inset 0 1px 0 rgb(255 255 255 / 22%), 0 24px 56px rgb(0 0 0 / 40%)");
  } else {
    set("--panel", "rgb(255 255 255 / 58%)");
    set("--panel-2", "rgb(255 255 255 / 70%)");
    set("--bg-2", "rgb(20 40 80 / 7%)");
    set("--line", "rgb(255 255 255 / 75%)");
    set("--line-2", "rgb(20 40 80 / 14%)");
    set("--shadow-1", "inset 0 1px 0 rgb(255 255 255 / 90%), 0 10px 30px rgb(30 50 90 / 10%)");
    set("--shadow-2", "inset 0 1px 0 rgb(255 255 255 / 95%), 0 18px 48px rgb(30 50 90 / 16%)");
  }
  // Fonds doux des couleurs qui ont un sens : une teinte posée sur le verre.
  for (const c of SOFTS) el.style.setProperty(`--${c}-soft`, `color-mix(in srgb, var(--${c}) ${dark ? 22 : 16}%, transparent)`);
  el.style.setProperty("--accent-soft", `color-mix(in srgb, var(--accent) ${dark ? 24 : 18}%, transparent)`);
}

// En automatique, le thème suit le passage du système en clair ou en sombre.
if (typeof matchMedia === "function") matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => theme.mode === "auto" && applyTheme());

export function setTheme(mode: ThemeMode) {
  theme.mode = mode;
  save("theme", mode);
  applyTheme();
}
export const toggleTheme = () => setTheme(isDark() ? "light" : "dark");

/** Enregistre thème et accent sur le compte, sans bloquer l'écran si le serveur ne répond pas. */
function push() {
  void put("/api/me/appearance", { palette: theme.palette, accent: theme.accent, ambiance: theme.ambiance, glass: theme.glass }).catch(() => {});
}
export function setAmbiance(id: string) {
  theme.ambiance = ambianceById(id).id;
  save("ambiance", theme.ambiance);
  applyTheme();
  push();
}
export function setGlass(on: boolean) {
  theme.glass = on;
  save("glass", on ? "1" : "0");
  applyTheme();
  push();
}
export function setPalette(id: string) {
  theme.palette = themeById(id).id;
  save("palette", theme.palette);
  applyTheme();
  push();
}
export function setAccent(id: string) {
  theme.accent = accentById(id).id;
  save("accent", theme.accent);
  applyTheme();
  push();
}

/** À la connexion : l'apparence choisie sur un autre écran arrive sur celui-ci. */
export async function loadAppearance() {
  try {
    const a = await get<{ palette: string | null; accent: string | null; ambiance?: string | null; glass?: boolean | null }>("/api/me/appearance");
    if (!a.palette && !a.accent && !a.ambiance && a.glass == null) return;
    theme.palette = themeById(a.palette ?? theme.palette).id;
    theme.accent = accentById(a.accent ?? theme.accent).id;
    theme.ambiance = ambianceById(a.ambiance ?? theme.ambiance).id;
    if (typeof a.glass === "boolean") theme.glass = a.glass;
    save("palette", theme.palette);
    save("accent", theme.accent);
    save("ambiance", theme.ambiance);
    save("glass", theme.glass ? "1" : "0");
    applyTheme();
  } catch {
    /* serveur plus ancien, ou hors ligne : on garde le réglage de cet écran */
  }
}
