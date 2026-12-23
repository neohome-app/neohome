import { tr, locale } from "./i18n.js";
import { lightActionText, type LightCaps } from "./light.js";
import type { HeatMode } from "./types.js";

export type Trigger =
  | { type: "threshold"; deviceId: string; key: string; op: "below" | "above"; value: number; hysteresis: number }
  | { type: "state"; deviceId: string; key: string; to: string | number | boolean | Array<string | number | boolean> }
  | { type: "time"; at: string; days: number[] }
  | { type: "sun"; event: "sunrise" | "sunset"; offset: number; days: number[] }
  | { type: "tempo"; colors: Array<1 | 2 | 3>; at: string }
  | { type: "mode"; to: HouseModeId[] }
  | { type: "button"; deviceId: string; action: string | null };

/** Nom d'un appui de bouton sans fil, tel que l'appareil l'annonce. */
const PRESSES: Record<string, string> = { single: tr("appui simple"), double: tr("double appui"), triple: tr("triple appui"), long: tr("appui long"), hold: tr("appui maintenu"), release: tr("relâchement"), on: tr("touche marche"), off: tr("touche arrêt"), toggle: tr("appui") };
export const pressLabel = (action: string | null): string => (action === null ? tr("n'importe quel appui") : (PRESSES[action] ?? action.replace(/_/g, " ")));

export type HouseModeId = "home" | "away" | "frost";
export const HOUSE_MODES: Record<HouseModeId, string> = { home: tr("Présent"), away: tr("Absent"), frost: tr("Hors-gel") };
export const TEMPO: Record<1 | 2 | 3, string> = { 1: tr("bleu"), 2: tr("blanc"), 3: tr("rouge") };

export type Condition =
  | { type: "value"; deviceId: string; key: string; op: "<" | "<=" | ">" | ">=" | "=" | "!="; value: string | number | boolean }
  | { type: "time"; after: string; before: string }
  | { type: "days"; days: number[] }
  | { type: "mode"; is: HouseModeId[] }
  | { type: "tempo"; day: "today" | "tomorrow"; colors: Array<1 | 2 | 3> }
  | { type: "sun"; when: "day" | "night" }
  | { type: "expr"; expr: string };

export type AutoAction =
  | { type: "scene"; sceneId: string }
  | { type: "heat"; deviceId: string; mode?: HeatMode; setpoint?: number }
  | { type: "power"; deviceId: string; value: boolean }
  | { type: "light"; deviceId: string; on?: boolean; brightness?: number; kelvin?: number; color?: string }
  /** Volets : un seul (`deviceId`, anciens scénarios), plusieurs (`deviceIds`), ou `all` (tous, même ceux ajoutés plus tard). */
  | { type: "cover"; deviceId?: string; deviceIds?: string[]; all?: boolean; position: number }
  | { type: "notify"; message: string }
  | { type: "wait"; minutes: number }
  | { type: "mode"; mode: HouseModeId }
  /** Bloc « si » au milieu des actions (façon Jeedom) : ses conditions, puis « alors » ou « sinon ». */
  | IfAction;
export interface IfAction {
  type: "if";
  conditions: Condition[];
  match: "all" | "any";
  then: AutoAction[];
  else: AutoAction[];
}
/** Blocs « si » l'un dans l'autre : trois niveaux au plus (comme le serveur). */
export const IF_DEPTH = 3;

export interface Automation {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: Trigger;
  extraTriggers: Trigger[];
  conditions: Condition[];
  match: "all" | "any";
  actions: AutoAction[];
  elseActions: AutoAction[];
  cooldownMinutes: number;
  lastRunAt: number | null;
  lastStatus: string | null;
}

export interface Run {
  id: number;
  automationId: string;
  at: number;
  trigger: string;
  status: "ok" | "partial" | "error" | "skipped";
  detail: string | null;
}

export interface CatalogKey {
  key: string;
  label: string;
  unit?: string;
  type: string;
  states?: Record<string, string>;
}
export interface CatalogSource {
  deviceId: string;
  name: string;
  /** Nom de la pièce (avec l'étage ou un numéro si deux pièces portent le même nom). */
  room: string;
  roomId?: string;
  kind: string;
  keys: CatalogKey[];
  actions: { setpoint?: { min: number; max: number; step: number }; modes?: HeatMode[]; power?: boolean; light?: LightCaps; cover?: { stop: boolean } };
  /** Appuis d'un bouton sans fil (« single », « double », « long »…), quand l'appareil en a. */
  buttons?: string[];
}
export interface Catalog {
  sources: CatalogSource[];
  scenes: Array<{ id: string; name: string; color: string; icon: string }>;
  rooms: Array<{ id: string; name: string; floor: string | null }>;
}

/** Les volets d'une action « volets » (hors « tous »), sans doublon. */
export function coverIds(a: { deviceId?: string; deviceIds?: string[] }): string[] {
  return [...new Set([...(a.deviceIds ?? []), ...(a.deviceId ? [a.deviceId] : [])])];
}

/** « Volet roulant · Cuisine » : le nom et la pièce, pour s'y retrouver dans les listes d'appareils. */
export function sourceLabel(s: Pick<CatalogSource, "name" | "room">): string {
  return s.room && s.room !== s.name ? `${s.name} · ${s.room}` : s.name;
}

export const DAYS = [tr("lun"), tr("mar"), tr("mer"), tr("jeu"), tr("ven"), tr("sam"), tr("dim")];
const MODE_LABEL: Record<string, string> = { heat: tr("confort"), eco: tr("éco"), off: tr("arrêt"), boost: tr("boost") };
const hhmm = (at: string) => {
  const [h, m] = at.split(":").map(Number);
  return `${h} h${m ? ` ${String(m).padStart(2, "0")}` : ""}`;
};
const daysText = (d: number[]) => (d.length === 7 ? tr("tous les jours") : d.join() === "1,2,3,4,5" ? tr("en semaine") : d.join() === "6,7" ? tr("le week-end") : d.map((x) => DAYS[x - 1]).join(", "));
const OPS: Record<string, string> = { "<": tr("est sous"), "<=": tr("est au plus"), ">": tr("dépasse"), ">=": tr("est au moins"), "=": tr("vaut"), "!=": tr("ne vaut pas") };

/* ---------- Vue « en un coup d'œil » : Quand → Si → Alors, appareils regroupés ---------- */

export type FlowIcon = "temp" | "gauge" | "clock" | "sun" | "home" | "state" | "tempo" | "power" | "bell" | "scene" | "heat" | "wait" | "days" | "expr" | "boiler" | "light" | "cover" | "if" | "else";
/** Test à évaluer avec la valeur du moment (pastille verte / grise). */
export interface FlowTest {
  op: "<" | "<=" | ">" | ">=" | "=" | "!=";
  value: string | number | boolean;
}
/** Un appareil d'un groupe : « Salon », avec sa valeur du moment. */
export interface FlowChip {
  label: string;
  deviceId?: string;
  key?: string;
  unit?: string;
}
export interface FlowItem {
  icon: FlowIcon;
  text: string;
  /** Appareils concernés (groupe), ou heures d'un déclencheur horaire. */
  chips: FlowChip[];
  /** Appareil seul : sa valeur du moment est affichée à côté du texte. */
  now?: FlowChip;
  test?: FlowTest;
  /** Condition sur le mode de la maison. */
  modes?: HouseModeId[];
  /** Détail au survol (message d'alerte…). */
  title?: string;
  /** Niveau dans les blocs « si » (0 : action du scénario). */
  depth?: number;
  /** Couleur demandée à une lumière (`#rrggbb`), montrée en pastille. */
  swatch?: string;
}
export interface Flow {
  when: FlowItem[];
  ifs: FlowItem[];
  any: boolean;
  thens: FlowItem[];
  elses: FlowItem[];
}
/** Valeurs du moment : par appareil puis par clé ; `mode` = mode de la maison. */
export interface Live {
  values: Record<string, Record<string, unknown>>;
  mode?: HouseModeId | null;
}

const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const frList = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} et ${xs.at(-1)}`);
/** « Sonde t° Salon » → « Salon », « Radiateur chambre bleue » → « Chambre bleue ». */
export function shortName(name: string): string {
  const s = name.replace(/^(sonde( t°| de température| temp\.?)?|radiateur|thermostat|tête( thermostatique)?|capteur|détecteur)\s+/i, "").trim();
  return cap(s || name);
}
const NUM_OPS: Record<FlowTest["op"], string> = { "<": tr("moins de"), "<=": tr("au plus"), ">": tr("plus de"), ">=": tr("au moins"), "=": "", "!=": tr("pas") };

/** La valeur du moment passe-t-elle le test ? (null : valeur inconnue) */
export function passes(test: FlowTest, current: unknown): boolean | null {
  if (current === undefined || current === null) return null;
  if (test.op === "=" || test.op === "!=") {
    const same = typeof test.value === "number" ? Number(current) === test.value : String(current) === String(test.value);
    return same === (test.op === "=");
  }
  const a = Number(current);
  const b = Number(test.value);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return test.op === "<" ? a < b : test.op === "<=" ? a <= b : test.op === ">" ? a > b : a >= b;
}

/** Valeur du moment d'une pastille, mise en forme (« 17,3° », « 86 W »). */
export function liveText(chip: FlowChip, live: Live | null): string | null {
  if (!chip.deviceId || !chip.key) return null;
  const v = live?.values[chip.deviceId]?.[chip.key];
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const n = (Math.round(v * 10) / 10).toLocaleString(locale);
  return chip.unit === "°C" ? `${n}°` : chip.unit ? `${n} ${chip.unit}` : n;
}

export function flow(a: Pick<Automation, "trigger" | "conditions" | "actions"> & Partial<Pick<Automation, "extraTriggers" | "elseActions" | "match">>, cat: Catalog | null): Flow {
  const src = (id: string) => cat?.sources.find((s) => s.deviceId === id);
  const keyOf = (id: string, k: string) => src(id)?.keys.find((x) => x.key === k);
  const name = (id: string) => src(id)?.name ?? id;
  const label = (id: string, k: string) => keyOf(id, k)?.label ?? k;
  const unit = (id: string, k: string) => keyOf(id, k)?.unit;
  const val = (id: string, k: string, v: unknown) => {
    const key = keyOf(id, k);
    if (key?.states && String(v) in key.states) return `« ${key.states[String(v)]!.toLowerCase()} »`;
    if (typeof v === "boolean") return v ? tr("oui") : tr("non");
    // Espace insécable et vrai signe moins : « −3 °C » ne se coupe pas en fin de ligne.
    if (typeof v === "number") return `${v.toLocaleString(locale).replace("-", "−")}${key?.unit ? `\u00a0${key.unit}` : ""}`;
    return String(v);
  };
  const chip = (id: string, k: string): FlowChip => ({ label: shortName(name(id)), deviceId: id, key: k, unit: unit(id, k) });
  const iconOf = (id: string, k: string): FlowIcon => (id === "boiler" ? "boiler" : k === "temperature" || unit(id, k) === "°C" ? "temp" : k === "on" ? "power" : "gauge");
  const isBoiler = (id: string) => /chaudi/i.test(name(id));

  /* --- Quand --- */
  const triggers = [a.trigger, ...(a.extraTriggers ?? [])];
  const when: FlowItem[] = [];
  const seen = new Set<Trigger>();
  for (const t of triggers) {
    if (seen.has(t)) continue;
    if (t.type === "time") {
      const same = triggers.filter((x): x is Extract<Trigger, { type: "time" }> => x.type === "time" && x.days.join() === t.days.join());
      same.forEach((x) => seen.add(x));
      const times = [...new Set(same.map((x) => x.at))].sort();
      const mins = times.map((x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3)));
      const step = 1440 / times.length;
      const regular = times.length >= 3 && Number.isInteger(step / 60) && mins.every((m, i) => (mins[(i + 1) % mins.length]! - m + 1440) % 1440 === step);
      if (times.length === 1) when.push({ icon: "clock", text: cap(tr("{days} à {times}", { days: daysText(t.days), times: hhmm(times[0]!) })), chips: [] });
      else when.push({ icon: "clock", text: regular ? tr("Toutes les {v} h{v2}", { v: step / 60, v2: t.days.length === 7 ? "" : `, ${daysText(t.days)}` }) : cap(daysText(t.days)), chips: times.map((x) => ({ label: hhmm(x) })) });
    } else if (t.type === "threshold") {
      const same = triggers.filter((x): x is Extract<Trigger, { type: "threshold" }> => x.type === "threshold" && x.key === t.key && x.op === t.op && x.value === t.value && unit(x.deviceId, x.key) === unit(t.deviceId, t.key));
      same.forEach((x) => seen.add(x));
      const test: FlowTest = { op: t.op === "below" ? "<" : ">", value: t.value };
      const side = t.op === "below" ? tr("sous") : tr("au-dessus de");
      const v = val(t.deviceId, t.key, t.value);
      const temp = iconOf(t.deviceId, t.key) === "temp";
      if (same.length > 1) {
        when.push({ icon: iconOf(t.deviceId, t.key), text: temp ? tr("Une pièce passe {side} {v}", { side, v }) : tr("{label} : l'un passe {side} {v}", { label: cap(label(t.deviceId, t.key)), side, v }), chips: same.map((x) => chip(x.deviceId, x.key)), test });
      } else if (t.deviceId === "outside" && t.key === "temperature") {
        when.push({ icon: "temp", text: tr("Dehors, il fait {v} {v2}", { v: t.op === "below" ? tr("moins de") : tr("plus de"), v2: v }), chips: [], now: chip(t.deviceId, t.key), test });
      } else {
        when.push({ icon: iconOf(t.deviceId, t.key), text: `${shortName(name(t.deviceId))} : ${label(t.deviceId, t.key).toLowerCase()} ${side} ${v}`, chips: [], now: chip(t.deviceId, t.key), test });
      }
    } else if (t.type === "state") {
      seen.add(t);
      const to = (Array.isArray(t.to) ? t.to : [t.to]).map((x) => val(t.deviceId, t.key, x)).join(tr(" ou "));
      when.push({ icon: iconOf(t.deviceId, t.key) === "gauge" ? "state" : iconOf(t.deviceId, t.key), text: tr("{name} : {deviceId} devient {to}", { name: shortName(name(t.deviceId)), deviceId: label(t.deviceId, t.key).toLowerCase(), to }), chips: [] });
    } else if (t.type === "sun") {
      seen.add(t);
      {
        const rise = t.event === "sunrise", m = Math.abs(t.offset ?? 0), days = daysText(t.days);
        const text = !t.offset
          ? rise ? tr("{days}, au lever du soleil", { days }) : tr("{days}, au coucher du soleil", { days })
          : t.offset < 0
            ? rise ? tr("{days}, {m} min avant le lever du soleil", { days, m }) : tr("{days}, {m} min avant le coucher du soleil", { days, m })
            : rise ? tr("{days}, {m} min après le lever du soleil", { days, m }) : tr("{days}, {m} min après le coucher du soleil", { days, m });
        when.push({ icon: "sun", text: cap(text), chips: [] });
      }
    } else if (t.type === "button") {
      seen.add(t);
      when.push({ icon: "power", text: `${shortName(name(t.deviceId))} : ${pressLabel(t.action)}`, chips: [] });
    } else if (t.type === "tempo") {
      seen.add(t);
      when.push({ icon: "tempo", text: tr("Demain est un jour Tempo {v}", { v: t.colors.map((c) => TEMPO[c]).join(tr(" ou ")) }), chips: [], title: tr("Vérifié à {at}", { at: hhmm(t.at) }) });
    } else {
      seen.add(t);
      when.push({ icon: "home", text: tr("La maison passe en {v}", { v: t.to.map((m) => HOUSE_MODES[m]).join(tr(" ou ")) }), chips: [] });
    }
  }

  /* --- Si --- */
  const condItems = (conditions: Condition[], match: "all" | "any" | undefined): FlowItem[] => {
  const ifs: FlowItem[] = [];
  const done = new Set<Condition>();
  for (const c of conditions) {
    if (done.has(c)) continue;
    done.add(c);
    if (c.type === "value" && c.key === "on" && (c.op === "=" || c.op === "!=")) {
      const on = (c.value === true) === (c.op === "=");
      ifs.push({ icon: "power", text: isBoiler(c.deviceId) ? tr("Chaudière {v}", { v: on ? tr("allumée") : tr("coupée") }) : `${name(c.deviceId)} : ${on ? tr("allumé") : tr("coupé")}`, chips: [], now: { label: "", deviceId: c.deviceId, key: "on" }, test: { op: "=", value: on } });
    } else if (c.type === "value") {
      const same = conditions.filter((x): x is Extract<Condition, { type: "value" }> => x.type === "value" && x.key === c.key && x.op === c.op && x.value === c.value && unit(x.deviceId, x.key) === unit(c.deviceId, c.key) && !(x.key === "on"));
      same.forEach((x) => done.add(x));
      const test: FlowTest = { op: c.op, value: c.value };
      const v = val(c.deviceId, c.key, c.value);
      const numeric = typeof c.value === "number";
      const rule = numeric ? (c.op === "=" ? v : `${NUM_OPS[c.op]} ${v}`) : `${OPS[c.op]} ${v}`;
      if (same.length > 1) ifs.push({ icon: iconOf(c.deviceId, c.key), text: `${cap(label(c.deviceId, c.key))} : ${rule} ${match === "any" ? "quelque part" : "partout"}`, chips: same.map((x) => chip(x.deviceId, x.key)), test });
      else ifs.push({ icon: iconOf(c.deviceId, c.key), text: `${shortName(name(c.deviceId))} : ${label(c.deviceId, c.key).toLowerCase()} ${numeric ? rule : `${OPS[c.op]} ${v}`}`, chips: [], now: chip(c.deviceId, c.key), test });
    } else if (c.type === "time") ifs.push({ icon: "clock", text: tr("Entre {after} et {before}", { after: hhmm(c.after), before: hhmm(c.before) }), chips: [] });
    else if (c.type === "mode") ifs.push({ icon: "home", text: tr("Maison en {v}", { v: c.is.map((m) => HOUSE_MODES[m]).join(tr(" ou ")) }), chips: [], modes: c.is });
    else if (c.type === "tempo") ifs.push({ icon: "tempo", text: tr("{v} : jour {v2}", { v: c.day === "today" ? tr("Aujourd'hui") : tr("Demain"), v2: c.colors.map((x) => TEMPO[x]).join(tr(" ou ")) }), chips: [] });
    else if (c.type === "sun") ifs.push({ icon: "sun", text: c.when === "day" ? tr("Il fait jour") : tr("Il fait nuit"), chips: [] });
    else if (c.type === "expr") ifs.push({ icon: "expr", text: tr("Formule vraie"), chips: [], title: c.expr });
    else ifs.push({ icon: "days", text: cap(daysText(c.days)), chips: [] });
  }
  return ifs;
  };
  const ifs = condItems(a.conditions, a.match);

  /* --- Alors / Sinon --- */
  const acts = (list: AutoAction[], depth = 0): FlowItem[] => {
    const out: FlowItem[] = [];
    const used = new Set<AutoAction>();
    for (const x of list) {
      if (used.has(x)) continue;
      used.add(x);
      if (x.type === "if") {
        // « Si la cuisine est occupée » ; les actions d'« alors » et de « sinon » en retrait dessous.
        const conds = condItems(x.conditions, x.match).map((c) => c.text.charAt(0).toLowerCase() + c.text.slice(1));
        out.push({ icon: "if", text: tr("Si {v}", { v: conds.join(x.match === "any" ? tr(" ou ") : tr(" et ")) || "…" }), chips: [], depth });
        out.push(...acts(x.then, depth + 1));
        if (x.else.length) {
          out.push({ icon: "else", text: tr("Sinon"), chips: [], depth });
          out.push(...acts(x.else, depth + 1));
        }
        continue;
      }
      if (x.type === "scene") out.push({ icon: "scene", text: tr("Scène {v}", { v: cat?.scenes.find((s) => s.id === x.sceneId)?.name ?? x.sceneId }), chips: [] });
      else if (x.type === "power") out.push({ icon: "power", text: isBoiler(x.deviceId) ? tr("{v} la chaudière", { v: x.value ? tr("Rallumer") : tr("Couper") }) : `${x.value ? tr("Allumer") : tr("Couper")} ${name(x.deviceId)}`, chips: [] });
      else if (x.type === "light") {
        const { type: _t, deviceId: _d, ...value } = x;
        out.push({ icon: "light", text: value.on === false ? tr("Éteindre {deviceId}", { deviceId: name(x.deviceId) }) : `${name(x.deviceId)} : ${lightActionText(value)}`, chips: [], swatch: value.on === false ? undefined : value.color });
      } else if (x.type === "cover") {
        const ids = coverIds(x);
        // Plusieurs volets : « Fermer 10 volets », avec la pièce de chacun en pastille ; « tous les volets » s'ils sont tous visés.
        const who = x.all ? tr("tous les volets") : !ids.length ? tr("… (volets à choisir)") : ids.length === 1 ? name(ids[0]!) : tr("{n} volets", { n: ids.length });
        // Une pastille par pièce (deux volets dans la cuisine : une seule pastille « Cuisine »).
        const chips = !x.all && ids.length > 1 ? [...new Set(ids.map((id) => cat?.sources.find((s) => s.deviceId === id)?.room ?? shortName(name(id))))].map((label) => ({ label })) : [];
        out.push({ icon: "cover", text: x.position <= 0 ? tr("Fermer {deviceId}", { deviceId: who }) : x.position >= 100 ? tr("Ouvrir {deviceId}", { deviceId: who }) : tr(x.all || ids.length > 1 ? "Ouvrir {deviceId} à {position} % (fermés à {closed} %)" : "Ouvrir {deviceId} à {position} % (fermé à {closed} %)", { deviceId: who, position: Math.round(x.position), closed: 100 - Math.round(x.position) }), chips });
      }
      else if (x.type === "notify") out.push({ icon: "bell", text: tr("M'alerter"), chips: [], title: x.message });
      else if (x.type === "wait") out.push({ icon: "wait", text: tr("Attendre {v} min", { v: x.minutes.toLocaleString(locale) }), chips: [] });
      else if (x.type === "mode") out.push({ icon: "home", text: tr("Maison en {v}", { v: HOUSE_MODES[x.mode] }), chips: [] });
      else {
        const setting = (h: Extract<AutoAction, { type: "heat" }>) => ((h as { frost?: boolean }).frost ? tr("en hors-gel") : h.setpoint !== undefined ? tr("à {v} °C", { v: h.setpoint.toLocaleString(locale) }) : h.mode ? tr("en {v}", { v: MODE_LABEL[h.mode] ?? h.mode }) : "");
        // Seulement les radiateurs qui se suivent : l'ordre des actions compte (attente entre deux).
        const same: Array<Extract<AutoAction, { type: "heat" }>> = [];
        for (let i = list.indexOf(x); i < list.length; i++) {
          const y = list[i]!;
          if (y.type !== "heat" || setting(y) !== setting(x)) break;
          same.push(y);
          used.add(y);
        }
        if (same.length > 1) out.push({ icon: "heat", text: tr("{length} radiateurs {x}", { length: same.length, x: setting(x) }), chips: same.map((h) => ({ label: shortName(name(h.deviceId)) })) });
        else out.push({ icon: "heat", text: `${shortName(name(x.deviceId))} ${setting(x)}`.trim(), chips: [] });
      }
    }
    // Chaque action garde son niveau (en retrait sous son « si »).
    return out.map((it) => (it.depth === undefined ? { ...it, depth } : it));
  };

  return { when, ifs, any: a.match === "any", thens: acts(a.actions), elses: acts(a.elseActions ?? []) };
}

/** Une condition est-elle remplie en ce moment ? (null : on ne sait pas — heure, formule…) */
export function itemOk(item: FlowItem, live: Live | null, any = false): boolean | null {
  if (!live) return null;
  if (item.modes) return live.mode ? item.modes.includes(live.mode) : null;
  if (!item.test) return null;
  const targets = item.chips.length ? item.chips : item.now ? [item.now] : [];
  if (!targets.length) return null;
  const results = targets.map((c) => (c.deviceId && c.key ? passes(item.test!, live.values[c.deviceId]?.[c.key]) : null));
  if (any) return results.some((r) => r === true) ? true : results.every((r) => r === false) ? false : null;
  return results.some((r) => r === false) ? false : results.every((r) => r === true) ? true : null;
}
