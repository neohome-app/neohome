import type { AutoAction, AutomationDraft as AutomationInput, Condition, Trigger } from "../automation/engine.js";
import type { Device } from "../devices.js";
import type { BoilerReport } from "../energy/boiler.js";
import type { BoilerAlert } from "../energy/service.js";
import type { Room } from "../registry/repo.js";
import { lightText } from "../commands/light.js";

/**
 * Assistant NeoHome, sans IA : il comprend des phrases simples en français
 * (questions, ordres, programmations) et propose ce qu'il a compris. Rien n'est
 * exécuté sans que l'utilisateur valide.
 */

export type Card =
  | { type: "automation"; title: string; draft: AutomationInput; sentence: string }
  | { type: "actions"; title: string; actions: AutoAction[]; confirm: string; danger?: boolean }
  | { type: "boiler-alert"; title: string; alert: BoilerAlert }
  | { type: "link"; label: string; href: string }
  /** Porte de garage : une impulsion, qui ne part qu'au doigt (jamais à la voix, jamais toute seule). */
  | { type: "gate"; deviceId: string; name: string };

export interface Reply {
  text: string;
  cards?: Card[];
  suggestions?: string[];
  /** Question en suspens : la prochaine réponse de l'utilisateur la complète. */
  pending?: string;
}

export interface AssistantContext {
  devices: Device[];
  rooms: Room[];
  read: (deviceId: string, key: string) => { value: unknown; time: number } | undefined;
  boiler: BoilerReport | null;
  boilerAlert: BoilerAlert;
  scenes: Array<{ id: string; name: string }>;
  now?: number;
  /** Nom de la maison (l'assistant parle d'elle, pas d'ailleurs). */
  site?: string;
}

/** Minuscules, sans accents ni ponctuation superflue. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, " ")
    .replace(/°c?/g, " deg ")
    .replace(/\bdegres?\b/g, " deg ")
    .replace(/[^a-z0-9:,.\s-]/g, " ")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const fr1 = (n: number) => n.toLocaleString("fr-FR", { maximumFractionDigits: 1 });
/** « 07:00 » → « 7 h », « 06:30 » → « 6 h 30 ». */
const hhmm = (at: string) => {
  const [h, m] = at.split(":").map(Number);
  return `${h} h${m ? ` ${String(m).padStart(2, "0")}` : ""}`;
};
const DAYS = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"];

function ago(t: number, now: number) {
  const m = Math.round((now - t) / 60_000);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `il y a ${h} h${m % 60 ? ` ${String(m % 60).padStart(2, "0")}` : ""}` : `il y a ${Math.round(h / 24)} jours`;
}

const isHeating = (d: Device) => d.kind === "trv" || d.kind === "thermostat";

/* ---------- Repérage des éléments de la phrase ---------- */

export function findRooms(t: string, rooms: Room[], devices: Device[]): Room[] | "all" | null {
  if (/\b(toutes? les pieces|partout|toute la maison|tous les radiateurs|toute la baraque|la maison entiere)\b/.test(t)) return "all";
  const found: Room[] = [];
  // Les noms les plus longs d'abord (« chambre rdc » avant « chambre »).
  for (const r of [...rooms].sort((a, b) => b.name.length - a.name.length)) {
    const n = norm(r.name);
    if (!n) continue;
    const re = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    if (re.test(t) && !found.some((f) => norm(f.name).includes(n))) found.push(r);
  }
  // Un mot du nom suffit s'il ne désigne qu'une pièce (« salon » → « Salon-cuisine »).
  if (!found.length) {
    const words = new Set(t.split(" ").filter((w) => w.length >= 4));
    const hits = rooms.filter((r) => norm(r.name).split(" ").some((w) => w.length >= 4 && words.has(w)));
    if (hits.length === 1) found.push(hits[0]!);
  }
  // Un étage cité (« l'étage », « le rez de chaussée »)
  if (!found.length) {
    const floors = [...new Set(rooms.map((r) => r.floor).filter((f): f is string => Boolean(f)))];
    for (const f of floors) if (t.includes(norm(f))) found.push(...rooms.filter((r) => r.floor === f));
  }
  void devices;
  return found.length ? found : null;
}

function heatersIn(rooms: Room[] | "all", devices: Device[]) {
  return devices.filter((d) => isHeating(d) && (rooms === "all" || rooms.some((r) => r.id === d.room)));
}

/** Température visée : le dernier nombre suivi de « degrés » (« de 18 à 20 degrés » → 20). */
export function findTemp(t: string): number | null {
  const all = [...t.matchAll(/(\d{1,2}(?:[.,]\d)?)\s*deg\b/g)].map((m) => Number(m[1]!.replace(",", ".")));
  if (all.length) return all.at(-1)!;
  const a = t.match(/\ba\s+(\d{1,2}(?:[.,]5)?)\s*(?:$|[ ,.]|pour|dans|et)/);
  return a ? Number(a[1]!.replace(",", ".")) : null;
}

/** Heure « 7 h », « 7h30 », « 07:30 », « 7 heures », « midi ». */
function findTime(t: string): string | null {
  if (/\bmidi\b/.test(t)) return "12:00";
  if (/\bminuit\b/.test(t)) return "00:00";
  const m = t.match(/\b(?:a|vers|des)?\s*(\d{1,2})\s*(?:h|:|heures?)\s*(\d{2})?\b(?!\s*(?:de suite|d affilee))/);
  if (!m) return null;
  // « depuis 2 h », « pendant 3 h » : une durée, pas une heure.
  const before = t.slice(0, m.index ?? 0);
  if (/\b(depuis|pendant|durant|plus de|moins de)\s*$/.test(before)) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function findDays(t: string): number[] | null {
  if (/\ben semaine\b|\bdu lundi au vendredi\b|\bjours? ouvres?\b/.test(t)) return [1, 2, 3, 4, 5];
  if (/\bweek ?end\b|\bsamedi et dimanche\b/.test(t)) return [6, 7];
  const named = DAYS.map((d, i) => (new RegExp(`\\b${d}s?\\b`).test(t) ? i + 1 : 0)).filter(Boolean);
  if (named.length) return named;
  if (/\btous les (jours|matins|soirs)\b|\bchaque (jour|matin|soir)\b|\bquotidien/.test(t)) return [1, 2, 3, 4, 5, 6, 7];
  return null;
}

function findScene(t: string, scenes: Array<{ id: string; name: string }>) {
  return [...scenes].sort((a, b) => b.name.length - a.name.length).find((s) => new RegExp(`\\b${norm(s.name)}\\b`).test(t)) ?? null;
}

function boilerPower(t: string): boolean | null {
  if (!/\b(chaudiere|chauffage central|bruleur)\b/.test(t)) return null;
  if (/\b(coupe|couper|coupee|eteins?|eteindre|eteinte|arrete|arreter|stop)\b/.test(t)) return false;
  if (/\b(allume|allumer|allumee|rallume|rallumer|rallumee|demarre|demarrer|relance|relancer|remets? en marche|mets? en marche|sous tension)\b/.test(t)) return true;
  return null;
}

/** Prises, interrupteurs, lumières qu'on peut nommer (la chaudière a ses propres phrases). */
const SWITCHABLE = new Set<Device["kind"]>(["plug", "switch", "light"]);
const STOP_WORDS = new Set(["de", "du", "des", "la", "le", "les", "l", "d", "a", "au", "aux", "en", "et", "mon", "ma", "mes"]);

/** « la prise du pc », « prise pc », « le pc » → l'appareil « Prise PC ». */
export function findSwitchable(t: string, devices: Device[]): Device | null {
  const words = new Set(t.split(" ").filter((w) => !STOP_WORDS.has(w)));
  let best: { d: Device; score: number } | null = null;
  for (const d of devices) {
    if (!SWITCHABLE.has(d.kind)) continue;
    const name = norm(d.name).split(" ").filter((w) => w && !STOP_WORDS.has(w));
    const hit = name.filter((w) => words.has(w) || words.has(`${w}s`));
    // Le mot propre au nom (« pc », « lampe du bureau »…) doit être là ; « prise » seule ne suffit pas s'il y en a plusieurs.
    const specific = name.filter((w) => !/^(prise|prises|interrupteur|lampe|lumiere)$/.test(w));
    if (!hit.length || (specific.length && !specific.some((w) => words.has(w)))) continue;
    const score = hit.length / name.length;
    if (!best || score > best.score) best = { d, score };
  }
  return best?.d ?? null;
}

/** Marche / arrêt demandé (« mets sur off », « coupe », « éteins », « allume », « on »). */
export function switchPower(t: string): boolean | null {
  if (/\b(coupe|couper|coupee|eteins?|eteindre|eteinte|arrete|arreter|stop|off|desactive|desactiver|debranche)\b/.test(t)) return false;
  if (/\b(allume|allumer|allumee|rallume|rallumer|on|active|activer|demarre|remets? en marche|mets? en marche|rebranche)\b/.test(t)) return true;
  return null;
}

/**
 * Confort ressenti : « j'ai froid », « on étouffe », « monte le chauffage »… → +1 / −1 °C sur la consigne.
 * Pas pour les questions (« il fait froid dehors ? ») ni pour la météo.
 */
export function comfortDelta(t: string): 1 | -1 | null {
  if (/\b(dehors|exterieur|meteo)\b/.test(t)) return null;
  const heatWord = /\b(chauffage|radiateurs?|temperature|consigne|chaleur)\b/;
  if (/\b(j ai froid|on a froid|il fait froid|fait froid|trop froid|on gele|on se gele|on se les gele|ca caille|on caille|ca pince|on se pele|glacial|glaciale|glaciere|frisquet|plus chaud)\b/.test(t)) return 1;
  if (/\b(monte|montes|monter|augmente|augmenter|remonte|remonter)\b/.test(t) && heatWord.test(t)) return 1;
  if (/\b(j ai chaud|on a chaud|il fait chaud|fait chaud|trop chaud|on etouffe|on crame|on cuit|etuve|fournaise|moins chaud)\b/.test(t)) return -1;
  if (/\b(baisse|baisser|diminue|diminuer|descends?|descendre)\b/.test(t) && heatWord.test(t)) return -1;
  return null;
}

/** Mode de la maison demandé (« passe en mode absent », « on est rentrés »). */
export function houseMode(t: string): "home" | "away" | null {
  if (/\bmode (absent|absence)\b|\bmaison en absence\b/.test(t)) return "away";
  if (/\bmode (present|presence)\b|\bon est (la|rentres?)\b/.test(t)) return "home";
  return null;
}

/* ---------- Phrases toutes faites ---------- */

export function describeTrigger(tr: Trigger, ctx: AssistantContext): string {
  if (tr.type === "time") {
    const d = tr.days.length === 7 ? "tous les jours" : tr.days.join() === "1,2,3,4,5" ? "en semaine" : tr.days.join() === "6,7" ? "le week-end" : `le ${tr.days.map((x) => DAYS[x - 1]).join(", ")}`;
    return `${d} à ${hhmm(tr.at)}`;
  }
  if (tr.type === "sun") return `${tr.offset ? `${Math.abs(tr.offset)} min ${tr.offset < 0 ? "avant" : "après"} le` : "au"} ${tr.event === "sunrise" ? "lever" : "coucher"} du soleil`;
  if (tr.type === "tempo") return `quand demain est un jour Tempo ${tr.colors.map((c) => ["", "bleu", "blanc", "rouge"][c]).join(" ou ")}`;
  if (tr.type === "mode") return `quand la maison passe en ${tr.to.map((m) => ({ home: "Présent", away: "Absent", frost: "Hors-gel" })[m]).join(" ou ")}`;
  const name = tr.deviceId === "outside" ? "dehors" : (ctx.devices.find((d) => d.id === tr.deviceId)?.name ?? tr.deviceId);
  if (tr.type === "button") return `quand on appuie sur ${name}`;
  if (tr.type === "threshold") return `quand il fait ${tr.op === "below" ? "moins" : "plus"} de ${fr1(tr.value)} °C ${tr.deviceId === "outside" ? "dehors" : `(${name})`}`;
  return `quand ${name} change d'état`;
}

export function describeActions(acts: AutoAction[], ctx: AssistantContext): string {
  const parts: string[] = [];
  for (const a of acts) {
    if (a.type === "power") {
      const d = ctx.devices.find((x) => x.id === a.deviceId);
      parts.push(d?.kind === "boiler-plug" ? (a.value ? "rallumer la chaudière" : "couper la chaudière") : `${a.value ? "allumer" : "couper"} ${d?.name.toLowerCase() ?? a.deviceId}`);
    }
    if (a.type === "light") {
      const { type: _t, deviceId, ...value } = a;
      const name = ctx.devices.find((x) => x.id === deviceId)?.name.toLowerCase() ?? deviceId;
      parts.push(value.on === false ? `éteindre ${name}` : `régler ${name} (${lightText(value)})`);
    }
  }
  const heat = acts.filter((a): a is Extract<AutoAction, { type: "heat" }> => a.type === "heat");
  if (heat.length) {
    const byTarget = new Map<string, string[]>();
    for (const h of heat) {
      const what = h.frost ? "en hors-gel" : h.setpoint !== undefined ? `à ${fr1(h.setpoint)} °C` : h.mode === "eco" ? "en éco" : h.mode === "off" ? "à l'arrêt" : "en confort";
      const d = ctx.devices.find((x) => x.id === h.deviceId);
      const room = ctx.rooms.find((r) => r.id === d?.room)?.name ?? d?.name ?? h.deviceId;
      const list = byTarget.get(what) ?? [];
      if (!list.includes(room)) list.push(room);
      byTarget.set(what, list);
    }
    for (const [what, rooms] of byTarget) parts.push(`${rooms.join(", ").replace(/, ([^,]*)$/, " et $1")} ${what}`);
  }
  for (const a of acts) {
    if (a.type === "scene") parts.push(`scène ${ctx.scenes.find((s) => s.id === a.sceneId)?.name ?? a.sceneId}`);
    if (a.type === "notify") parts.push("te prévenir");
    if (a.type === "mode") parts.push(`passer la maison en mode ${({ home: "Présent", away: "Absent", frost: "Hors-gel" } as const)[a.mode]}`);
  }
  return parts.join(", puis ");
}

const EXAMPLES = [
  "Quelle température dans le salon ?",
  "La chaudière fonctionne ?",
  "Mets la cuisine à 20 degrés",
  "Tous les matins à 7 h, rallume la chaudière et mets le salon et la cuisine à 20 degrés",
  "Quand il fait moins de 3 degrés dehors, allume la chaudière",
  "Préviens-moi si le brûleur n'a pas démarré depuis 2 h",
  "Lance la scène Absence",
];

/* ---------- Compréhension ---------- */

/** Mots qui ne font qu'une réponse à une question en suspens (« le salon », « toutes les pièces », « 21 degrés »). */
const ANSWER_FILLER = new Set(["et", "les", "la", "le", "l", "de", "du", "des", "d", "dans", "a", "au", "aux", "toutes", "tous", "toute", "tout", "pieces", "piece", "partout", "maison", "deg", "degre", "oui", "non", "plus", "moins", "en", "ou", "c", "est", "ca", "va", "stp", "merci"]);

/**
 * Une nouvelle demande complète (« quelle température dans le salon ») ne doit pas être collée à la
 * question en suspens : on ne garde « previous » que si la réponse se limite à des pièces, des nombres
 * ou des mots de liaison.
 */
function isStandalone(raw: string, ctx: AssistantContext): boolean {
  let t = norm(raw);
  for (const r of [...ctx.rooms].sort((a, b) => b.name.length - a.name.length)) {
    const n = norm(r.name);
    if (n) t = t.replace(new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), " ");
    for (const w of n.split(" ")) if (w.length >= 4) t = t.replace(new RegExp(`\\b${w}\\b`, "g"), " ");
  }
  const rest = t.split(/[\s,.;:]+/).filter((w) => w && !ANSWER_FILLER.has(w) && !/^\d+([.,]\d+)?$/.test(w));
  return rest.length >= 2;
}

export function respond(raw: string, ctx: AssistantContext, previous?: string): Reply {
  if (previous && isStandalone(raw, ctx)) previous = undefined;
  const now = ctx.now ?? Date.now();
  const text = previous ? `${previous} ; ${raw}` : raw;
  const t = norm(text);
  if (!t) return { text: "Je t'écoute. Voici ce que je sais faire :", suggestions: EXAMPLES };
  const plug = ctx.devices.find((d) => d.kind === "boiler-plug");

  // Aide
  if (/^(aide|help|\?|que sais tu faire|qu est ce que tu sais faire|tu sais faire quoi|bonjour|salut|hello|coucou)\b/.test(t)) {
    return { text: "Bonjour 👋 Pose-moi une question sur la maison, ou dis-moi quoi faire, maintenant ou à heure fixe. Je te montre toujours ce que j'ai compris avant d'agir.", suggestions: EXAMPLES };
  }

  // Alerte « brûleur pas démarré depuis… »
  if (/\b(alerte|alerter|previens|prevenir|signale|notifie|averti)/.test(t) && /\b(bruleur|chaudiere)\b/.test(t)) {
    const h = t.match(/(\d+(?:[.,]\d+)?)\s*(h|heures?|min|minutes?)\b/);
    const hours = h ? (h[2]!.startsWith("m") ? Number(h[1]!.replace(",", ".")) / 60 : Number(h[1]!.replace(",", "."))) : ctx.boilerAlert.hours;
    const alert: BoilerAlert = { ...ctx.boilerAlert, enabled: true, hours: Math.max(0.25, Math.min(72, hours)) };
    return {
      text: `Je te préviendrai si le brûleur n'a pas démarré depuis ${fr1(alert.hours)} h${alert.onlyWhenDemand ? ", quand une pièce demande de la chaleur" : ""}. Les alertes arrivent dans NeoHome et sur ton workflow (Telegram) s'il est réglé.`,
      cards: [{ type: "boiler-alert", title: "Alerte chaudière", alert }],
    };
  }

  const rooms = findRooms(t, ctx.rooms, ctx.devices);
  // Le nombre d'un seuil (« moins de 3 degrés dehors ») n'est pas une consigne.
  const thresholdRe = /\b(?:quand|si|des que|lorsqu)\b.*?\b(?:moins de|sous|en dessous de|inferieure? a|plus de|au dessus de|superieure? a|depasse)\s*(-?\d{1,2}(?:[.,]\d)?)(?:\s*deg)?/;
  const threshold = t.match(thresholdRe);
  const temp = findTemp(threshold ? t.replace(threshold[0], " ") : t);
  const time = findTime(t);
  const days = findDays(t);
  const scene = findScene(t, ctx.scenes);
  const power = boilerPower(t);
  const sw = power === null ? findSwitchable(t, ctx.devices) : null;
  const swPower = sw ? switchPower(t) : null;
  const frost = /\bhors gel\b/.test(t);
  const mode = houseMode(t);
  const eco = /\bmode eco\b|\ben eco\b/.test(t);
  const isQuestion = /\?|^(quelle?s?|quel|combien|est ce|est ce que|comment|ou en est|il fait combien|ca chauffe|la chaudiere (marche|fonctionne|tourne)|le bruleur (marche|fonctionne|tourne))/.test(t) || /\b(fonctionne|marche|tourne)\s*(t elle|t il)?\s*\??$/.test(t);

  // Actions demandées (communes à « maintenant », « à heure fixe » et « quand… »)
  const actions: AutoAction[] = [];
  if (power !== null && plug) actions.push({ type: "power", deviceId: plug.id, value: power });
  if (sw && swPower !== null) actions.push({ type: "power", deviceId: sw.id, value: swPower });
  if (scene && /\b(scene|lance|active|passe|mets?|mode)\b/.test(t)) actions.push({ type: "scene", sceneId: scene.id });
  if (mode && !scene) actions.push({ type: "mode", mode });
  const heatTarget = rooms ?? (temp !== null && /\b(radiateurs?|chauffage|vannes?)\b/.test(t) ? null : null);
  if ((temp !== null || frost || eco) && heatTarget) {
    for (const d of heatersIn(heatTarget, ctx.devices)) {
      actions.push(frost ? { type: "heat", deviceId: d.id, frost: true } : eco && temp === null ? { type: "heat", deviceId: d.id, mode: "eco" } : { type: "heat", deviceId: d.id, mode: "heat", setpoint: temp! });
    }
  }

  // Programmation : heure fixe, ou « quand il fait moins de X dehors »
  const scheduled = time !== null && (days !== null || /\b(tous|chaque|le matin|le soir|programme|automatiquement)\b/.test(t));
  if (scheduled || (threshold && actions.length)) {
    // Une température sans pièce : il faut savoir où.
    if (temp !== null && !rooms && !frost) {
      const many = t.match(/\bdans (\d+) pieces\b/);
      return {
        text: `D'accord pour ${fr1(temp)} °C${time ? ` à ${hhmm(time)}` : ""}. ${many ? `Quelles sont les ${many[1]} pièces` : "Dans quelles pièces"} ?`,
        suggestions: [ctx.rooms.filter((r) => heatersIn([r], ctx.devices).length).map((r) => r.name).slice(0, 3).join(", ").replace(/, ([^,]*)$/, " et $1"), "Toutes les pièces"],
        pending: text,
      };
    }
    if (!actions.length) return { text: "Je vois l'horaire, mais pas quoi faire. Par exemple : « rallume la chaudière », « mets le salon à 20 degrés », « lance la scène Confort ».", pending: text };
    let trigger: Trigger;
    const conditions: Condition[] = [];
    if (scheduled) {
      trigger = { type: "time", at: time!, days: days ?? [1, 2, 3, 4, 5, 6, 7] };
    } else {
      const below = /\b(moins de|sous|en dessous de|inferieure? a)\b/.test(threshold![0]);
      const value = Number(threshold![1]!.replace(",", "."));
      const roomFor = /\bdehors|exterieur/.test(t) || !rooms || rooms === "all" ? null : rooms[0]!;
      const sensor = roomFor ? heatersIn([roomFor], ctx.devices)[0] : null;
      trigger = { type: "threshold", deviceId: sensor?.id ?? "outside", key: "temperature", op: below ? "below" : "above", value, hysteresis: 1 };
      // Les actions de chauffage ne visent pas la pièce qui sert de déclencheur si on parlait de dehors.
    }
    if (power === true && plug && trigger.type !== "time") conditions.push({ type: "value", deviceId: plug.id, key: "on", op: "=", value: false });
    const actsText = describeActions(actions, ctx);
    const trText = describeTrigger(trigger, ctx);
    const name = (trigger.type === "time" ? `${trText.charAt(0).toUpperCase()}${trText.slice(1)}` : `Si ${trText.replace(/^quand /, "")}`).slice(0, 80);
    const draft: AutomationInput = { name, description: `Créé avec l'assistant : « ${raw.trim()} »`, enabled: true, trigger, conditions, actions: [...actions, ...(trigger.type === "threshold" ? [{ type: "notify" as const, message: `${trText.charAt(0).toUpperCase()}${trText.slice(1)} : ${actsText}.` }] : [])], cooldownMinutes: trigger.type === "time" ? 5 : 60 };
    return {
      text: `Voici le scénario que je te propose : ${trText}, ${actsText}. Ça te va ?`,
      cards: [{ type: "automation", title: name, draft, sentence: `${trText.charAt(0).toUpperCase()}${trText.slice(1)} → ${actsText}` }],
    };
  }

  // Confort ressenti (« j'ai froid au salon », « baisse le chauffage ») : consigne actuelle ± 1 °C.
  // (norm() retire le « ? » : on le cherche dans la phrase brute.)
  const delta = !actions.length && !scheduled && !threshold && temp === null && !isQuestion && !raw.includes("?") ? comfortDelta(t) : null;
  if (delta) {
    if (!rooms) {
      return { text: delta > 0 ? "Il fait froid où ? Je monte le chauffage dans quelle pièce ?" : "Il fait trop chaud où ? Je baisse le chauffage dans quelle pièce ?", suggestions: [...ctx.rooms.filter((r) => heatersIn([r], ctx.devices).length).map((r) => r.name), "Toutes les pièces"], pending: text };
    }
    const acts: AutoAction[] = [];
    const before: string[] = [];
    for (const d of heatersIn(rooms, ctx.devices)) {
      const sp = ctx.read(d.id, "setpoint")?.value;
      if (typeof sp !== "number") continue;
      acts.push({ type: "heat", deviceId: d.id, mode: "heat", setpoint: Math.max(5, Math.min(28, sp + delta)) });
      before.push(fr1(sp));
    }
    if (!acts.length) return { text: `Je ne connais pas la consigne actuelle${rooms === "all" ? "" : ` (${rooms.map((r) => r.name).join(", ")})`}. À combien de degrés je la mets ?`, pending: text };
    const what = describeActions(acts, ctx);
    return {
      text: `${delta > 0 ? "Je monte d'un degré" : "Je baisse d'un degré"} : ${what}${before.length === 1 ? ` (au lieu de ${before[0]} °C)` : ""}. Ça te va ?`,
      cards: [{ type: "actions", title: what, actions: acts, confirm: "Faire maintenant" }],
    };
  }

  // Ordres immédiats
  if (actions.length && !isQuestion) {
    const cut = actions.filter((a) => a.type === "power" && !a.value).map((a) => ctx.devices.find((d) => d.id === (a as { deviceId: string }).deviceId));
    const boilerCut = cut.some((d) => d?.kind === "boiler-plug");
    const crit = boilerCut || cut.some((d) => d?.critical);
    return {
      text: boilerCut ? `Attention : couper la chaudière arrête tout le chauffage. Je le fais ?` : crit ? `${cut.find((d) => d?.critical)?.name} est réglée pour demander confirmation. Je la coupe ?` : `Je fais ça : ${describeActions(actions, ctx)} ?`,
      cards: [{ type: "actions", title: describeActions(actions, ctx), actions, confirm: boilerCut ? "Couper la chaudière" : crit ? "Couper" : "Faire maintenant", danger: crit }],
    };
  }

  // « Combien consomme la prise du PC ? », « la prise du pc est allumée ? »
  if (sw && swPower === null) {
    const w = ctx.read(sw.id, "powerW");
    const on = ctx.read(sw.id, "on");
    const state = on?.value === true ? "allumée" : on?.value === false ? "coupée" : "dans un état inconnu";
    return {
      text: `${sw.name} est ${state}${typeof w?.value === "number" ? `, ${fr1(w.value)} W en ce moment (${ago(w.time, now)})` : ""}.`,
      cards: [{ type: "link", label: `Voir ${sw.name}`, href: `#/appareils/${sw.id}` }],
      suggestions: on?.value === false ? [`Allume ${sw.name.toLowerCase()}`] : [`Coupe ${sw.name.toLowerCase()}`],
    };
  }
  if ((temp !== null || frost) && !rooms && !isQuestion) {
    return { text: `Dans quelle pièce ?`, suggestions: [...ctx.rooms.filter((r) => heatersIn([r], ctx.devices).length).map((r) => r.name), "Toutes les pièces"], pending: text };
  }

  // Questions
  const b = ctx.boiler;
  if (/\b(chaudiere|bruleur|allumages?|cycles?|chauffe t elle)\b/.test(t) && b) {
    const lines = [b.verdict, `Brûleur ${b.burnerOn ? "actif" : "inactif"} en ce moment${b.watts !== null ? ` (${Math.round(b.watts)} W)` : ""}, courant sur la prise : ${b.powered ? "oui" : "non"}.`];
    if (b.today.cycles) lines.push(`Aujourd'hui : ${b.today.cycles} allumages, ${b.today.burnMinutes < 60 ? `${b.today.burnMinutes} min` : `${Math.floor(b.today.burnMinutes / 60)} h ${String(Math.round(b.today.burnMinutes % 60)).padStart(2, "0")}`} de flamme.`);
    if (b.health === "short-cycling") lines.push("Elle fait des cycles courts : un réglage de l'aquastat peut les allonger.");
    return { text: lines.join(" "), cards: [{ type: "link", label: "Voir la chaudière", href: "#/energie" }] };
  }
  if (/\b(dehors|exterieur|meteo)\b/.test(t)) {
    const o = ctx.read("outside", "temperature");
    return { text: o && typeof o.value === "number" ? `Il fait ${fr1(o.value)} °C dehors (${ago(o.time, now)}).` : "Je n'ai pas encore de mesure extérieure.", cards: [{ type: "link", label: "Voir la météo", href: "#/meteo" }] };
  }
  if (/\b(piles?|batteries?)\b/.test(t)) {
    const low = ctx.devices.map((d) => ({ d, v: ctx.read(d.id, "battery")?.value })).filter((x): x is { d: Device; v: number } => typeof x.v === "number").sort((a, b2) => a.v - b2.v);
    if (!low.length) return { text: "Aucun appareil ne m'a donné le niveau de sa pile." };
    const weak = low.filter((x) => x.v < 25);
    return { text: weak.length ? `Piles à changer : ${weak.map((x) => `${x.d.name} (${x.v} %)`).join(", ")}.` : `Toutes les piles vont bien. La plus basse : ${low[0]!.d.name}, ${low[0]!.v} %.` };
  }
  if (/\b(repond|repondent|en panne|hors ligne|morts?|deconnectes?)\b/.test(t)) {
    const dead = ctx.devices.filter((d) => /dead/i.test(String(ctx.read(d.id, "nodeStatus")?.value ?? "")));
    return { text: dead.length ? `Ne répondent pas : ${dead.map((d) => d.name).join(", ")}.` : "Tous les appareils répondent ✅" };
  }
  if (/\bquelles? pieces? (chauffent|chauffe)|ca chauffe ou\b/.test(t)) {
    const hot = ctx.rooms.filter((r) => heatersIn([r], ctx.devices).some((d) => Number(ctx.read(d.id, "valvePosition")?.value ?? 0) > 5));
    return { text: hot.length ? `Ça chauffe en ce moment : ${hot.map((r) => r.name).join(", ")}.` : "Aucune vanne n'est ouverte en ce moment." };
  }
  if (rooms || /\b(temperature|chaud|froid|il fait combien)\b/.test(t)) {
    const list = rooms === "all" || !rooms ? ctx.rooms.filter((r) => heatersIn([r], ctx.devices).length) : rooms;
    const lines = list.map((r) => {
      const d = heatersIn([r], ctx.devices)[0];
      const tm = d && ctx.read(d.id, "temperature");
      const sp = d && ctx.read(d.id, "setpoint");
      if (!tm || typeof tm.value !== "number") return `${r.name} : pas de mesure`;
      return `${r.name} : ${fr1(tm.value)} °C${typeof sp?.value === "number" ? ` (consigne ${fr1(sp.value)} °C)` : ""}, ${ago(tm.time, now)}`;
    });
    return { text: lines.join("\n") || "Je n'ai pas de pièce chauffée.", cards: list.length === 1 ? [{ type: "link", label: `Voir ${list[0]!.name}`, href: `#/pieces/${list[0]!.id}` }] : undefined };
  }

  return { text: "Je n'ai pas compris 🤔 Essaie une de ces phrases :", suggestions: EXAMPLES };
}
