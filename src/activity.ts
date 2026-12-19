import type { AutomationEngine } from "./automation/engine.js";
import type { Notifier } from "./automation/notify.js";
import type { Device } from "./devices.js";
import type { Store } from "./store/db.js";
import { coverText, lightText } from "./commands/light.js";

/**
 * Fil d'activité : ce qui s'est passé dans la maison, et pourquoi, en phrases simples.
 * On rassemble les ordres envoyés (avec leur origine : planning, scénario, interface…),
 * les exécutions de scénarios, les alertes, les changements de mode de la maison et les comptes.
 */

export interface ActivityItem {
  at: number;
  kind: "command" | "automation" | "alert" | "mode" | "heating" | "account";
  status: "ok" | "error" | "skipped" | "info";
  title: string;
  why: string;
  link?: string;
}

const MODE_FR: Record<string, string> = { home: "Présent", away: "Absent", frost: "Hors-gel" };
const HEAT_MODE: Record<string, string> = { heat: "chauffe", eco: "éco", off: "arrêt (hors-gel)", boost: "boost" };

export function originWhy(origin: string): string {
  // « planning … | correction par sonde : … » : l'origine, puis le complément (correction, reprise…).
  // « planning … | régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert » :
  // « Planning « Salon » : Confort — Régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert ».
  const [head, ...more] = origin.split(" | ");
  const base = baseWhy(head ?? "");
  return more.length ? [base, ...more.map((m) => m.trim().charAt(0).toUpperCase() + m.trim().slice(1))].join(" — ") : base;
}

function baseWhy(origin: string): string {
  const o = origin.trim();
  if (/^fin de régulation par sonde · /.test(o)) {
    const v = Number(o.replace(/^fin de régulation par sonde · /, ""));
    return `Fin de la régulation par sonde (plus de planning ni de réglage temporaire) : la tête reprend ${Number.isFinite(v) ? v.toLocaleString("fr-FR") : "sa consigne"} °C et se règle seule`;
  }
  if (/^consigne de la pièce · /.test(o)) {
    const v = Number(o.replace(/^consigne de la pièce · /, ""));
    return `Consigne de la pièce : ${Number.isFinite(v) ? v.toLocaleString("fr-FR") : "?"} °C (manuel)`;
  }
  if (/^fenêtre ouverte · /.test(o)) return `Fenêtre ouverte détectée (${o.replace(/^fenêtre ouverte · /, "")}) : chauffage en pause quelques minutes, en hors-gel`;
  if (/^planning /.test(o)) return `Planning « ${o.replace(/^planning /, "").replace(/ · /, " » : ")}`;
  if (/^dérogation/.test(o)) return `Réglage temporaire demandé depuis la pièce (${o.replace(/^dérogation /, "")})`;
  if (/^mode /.test(o)) return `La maison est passée en ${o.replace(/^mode /, "").replace(/ · .*/, "")}`;
  if (/^arrivée prévue/.test(o)) return "Préchauffage pour l'arrivée prévue";
  if (/^scénario /.test(o)) return `Scénario « ${o.replace(/^scénario /, "")} »`;
  if (/^scène /.test(o)) return `Scène ${o.replace(/^scène /, "").replace(/ · /, " (")}${o.includes(" · ") ? ")" : ""}`;
  if (o === "interface") return "Réglé à la main dans NeoHome";
  if (o === "assistant") return "Demandé à l'assistant";
  return o;
}

function commandTitle(name: string, action: string, value: unknown): string {
  if (action === "setpoint") return `${name} : consigne ${typeof value === "number" ? value.toLocaleString("fr-FR") : String(value)} °C`;
  if (action === "mode") return `${name} : mode ${HEAT_MODE[String(value)] ?? String(value)}`;
  if (action === "power") return `${name} ${value ? "allumée" : "coupée"}`;
  if (action === "light") return `${name} : ${lightText(value)}`;
  if (action === "cover") return `${name} : ${coverText(value)}`;
  if (action === "pulse") return `${name} : impulsion (ouvrir / fermer)`;
  if (action === "pingNode") return `${name} : vérification (ping)`;
  if (action === "refreshCCValues") return `${name} : relecture`;
  return `${name} : ${action}`;
}

export function buildActivity(deps: { store: Store; engine: AutomationEngine; notifier: Notifier; devices: Device[] }, opts: { since?: number; limit?: number } = {}): ActivityItem[] {
  const limit = opts.limit ?? 150;
  const since = opts.since ?? 0;
  const names = new Map(deps.devices.map((d) => [d.id, d.name]));
  const nodeName = (id: string) => {
    const m = /nœud-(\d+)$/.exec(id);
    const d = m ? deps.devices.find((x) => x.nodeId === Number(m[1])) : undefined;
    return d?.name ?? names.get(id) ?? id;
  };
  const items: ActivityItem[] = [];

  for (const c of deps.store.recentCommands(500)) {
    if (c.at < since) continue;
    // Les vérifications automatiques (ping, relecture) encombrent : on ne garde que celles faites à la main.
    if ((c.action === "pingNode" || c.action === "refreshCCValues") && c.origin !== "interface") continue;
    items.push({
      at: c.at,
      kind: "command",
      status: c.status === "ok" ? "ok" : c.status === "refused" ? "skipped" : "error",
      title: commandTitle(nodeName(c.deviceId), c.action, Array.isArray(c.value) ? c.value[0] : c.value),
      why: originWhy(c.origin) + (c.error ? ` — ${c.error}` : ""),
      link: names.has(c.deviceId) ? `#/appareils/${c.deviceId}` : undefined,
    });
  }

  const autos = new Map(deps.engine.list().map((a) => [a.id, a.name]));
  for (const r of deps.engine.runs(undefined, 300)) {
    if (r.at < since) continue;
    items.push({
      at: r.at,
      kind: "automation",
      status: r.status === "ok" ? "ok" : r.status === "skipped" ? "skipped" : "error",
      title: `Scénario « ${autos.get(r.automationId) ?? r.automationId} » ${r.status === "skipped" ? "non exécuté" : r.status === "ok" ? "exécuté" : r.status === "partial" ? "exécuté en partie" : "en échec"}`,
      why: `Déclenché par ${r.trigger}${r.detail ? ` — ${r.detail}` : ""}`,
      link: autos.has(r.automationId) ? `#/automatismes/${r.automationId}` : undefined,
    });
  }

  for (const n of deps.notifier.list()) {
    if (n.at < since) continue;
    items.push({ at: n.at, kind: "alert", status: n.level === "info" ? "info" : "error", title: `Alerte : ${n.title}`, why: n.message });
  }

  for (const m of deps.store.setting<Array<{ at: number; mode: string; why: string }>>("heating.modeLog", [])) {
    if (m.at < since) continue;
    items.push({ at: m.at, kind: "mode", status: "info", title: `Maison en ${MODE_FR[m.mode] ?? m.mode}`, why: m.why });
  }

  // Chauffage : fenêtres ouvertes, reprises.
  for (const e of deps.store.setting<Array<{ at: number; title: string; why: string }>>("heating.events", [])) {
    if (e.at < since) continue;
    items.push({ at: e.at, kind: "heating", status: "info", title: e.title, why: e.why });
  }

  // Comptes : invitations, activations, révocations, connexions refusées.
  const audit = deps.store.db.prepare("SELECT at, status, title, why FROM audit_log WHERE at >= ? ORDER BY at DESC LIMIT 300").all(since) as Array<{ at: number; status: string; title: string; why: string }>;
  for (const a of audit) {
    items.push({ at: a.at, kind: "account", status: a.status === "ok" ? "ok" : a.status === "error" ? "error" : "info", title: a.title, why: a.why });
  }

  return items.sort((a, b) => b.at - a.at).slice(0, limit);
}
