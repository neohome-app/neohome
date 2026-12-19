#!/usr/bin/env node
/**
 * Piloter NeoHome en ligne de commande (pour Nova et les scripts). Node 18+, aucune dépendance.
 *
 *   neohome.mjs etat                        état de la maison (pièces, dehors, chaudière, prises)
 *   neohome.mjs dis "mets la prise du pc sur off"   l'assistant NeoHome comprend la phrase et propose
 *   neohome.mjs fais [n]                    exécute la proposition n (1 par défaut) de la dernière réponse
 *   neohome.mjs prise "<nom>" on|off        allume / coupe une prise directement
 *
 * Jeton : variable NEOHOME_TOKEN, sinon ~/.config/neohome/token (créé par dist/tools/agent-token.js).
 * Adresse : NEOHOME_URL, sinon http://127.0.0.1:3081.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BASE = (process.env.NEOHOME_URL ?? "http://127.0.0.1:3081").replace(/\/+$/, "");
const CACHE = join(homedir(), ".cache", "neohome");
const LAST = join(CACHE, "derniere-reponse.json");

function token() {
  if (process.env.NEOHOME_TOKEN) return process.env.NEOHOME_TOKEN.trim();
  try {
    return readFileSync(join(homedir(), ".config", "neohome", "token"), "utf8").trim();
  } catch {
    fail("Pas de jeton : crée-le avec « docker compose exec -T neohome node dist/tools/agent-token.js Nova > ~/.config/neohome/token ».");
  }
}

function fail(msg) {
  console.error(`❌ ${msg}`);
  process.exit(1);
}

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch((e) => fail(`NeoHome injoignable (${BASE}) : ${e.message}`));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) fail(data.error ?? `HTTP ${res.status}`);
  return data;
}

const fr = (v, d = 1) => (typeof v === "number" ? v.toLocaleString("fr-FR", { maximumFractionDigits: d }) : "–");
const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

async function etat() {
  const [h, devices] = await Promise.all([api("GET", "/api/home"), api("GET", "/api/devices")]);
  const site = typeof h.site === "string" ? h.site : h.site?.name ?? "Maison";
  const lines = [`🏠 ${site} — dehors ${fr(h.outside?.temperature)} °C`];
  for (const r of h.rooms) {
    if (r.temperature == null && r.setpoint == null) continue;
    lines.push(`• ${r.name} : ${fr(r.temperature)} °C${r.setpoint != null ? ` (consigne ${fr(r.setpoint)} °C)` : ""}${r.heating ? " 🔥" : ""}`);
  }
  if (h.boiler) lines.push(`🔥 Chaudière : ${h.boiler.headline ?? h.boiler.verdict ?? ""}`.trim());
  for (const d of devices.filter((x) => x.kind === "plug" || x.kind === "switch" || x.kind === "light")) {
    const r = d.readings ?? {};
    lines.push(`🔌 ${d.name} : ${r.on === true ? "allumée" : r.on === false ? "coupée" : "état inconnu"}${typeof r.powerW === "number" ? `, ${fr(r.powerW)} W` : ""}`);
  }
  console.log(lines.join("\n"));
}

async function dis(phrase) {
  if (!phrase) fail("Il manque la phrase : neohome.mjs dis \"…\"");
  let previous;
  try {
    const last = JSON.parse(readFileSync(LAST, "utf8"));
    if (last.pending && Date.now() - last.at < 10 * 60_000) previous = last.pending;
  } catch {}
  const r = await api("POST", "/api/assistant", { text: phrase, ...(previous ? { previous } : {}) });
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(LAST, JSON.stringify({ at: Date.now(), ...r }));
  console.log(r.text);
  (r.cards ?? []).forEach((c, i) => {
    if (c.type === "link") return;
    const what = c.type === "automation" ? `scénario « ${c.title} » : ${c.sentence}` : c.type === "actions" ? c.title : c.type === "boiler-alert" ? c.title : c.type;
    console.log(`  [${i + 1}] ${what}${c.danger ? "  ⚠️ À FAIRE CONFIRMER" : ""}`);
  });
  if ((r.cards ?? []).some((c) => c.type !== "link")) console.log("→ « neohome.mjs fais <n> » pour exécuter.");
  if (r.suggestions?.length) console.log(`Exemples : ${r.suggestions.map((s) => `« ${s} »`).join(", ")}`);
}

async function fais(n = 1) {
  let last;
  try {
    last = JSON.parse(readFileSync(LAST, "utf8"));
  } catch {
    fail("Rien à exécuter : demande d'abord avec « dis ».");
  }
  if (Date.now() - last.at > 15 * 60_000) fail("La dernière proposition a plus de 15 minutes : redemande avec « dis ».");
  const c = (last.cards ?? [])[n - 1];
  if (!c || c.type === "link") fail(`Pas de proposition n° ${n}.`);
  if (c.type === "actions") {
    const r = await api("POST", "/api/assistant/run", { actions: c.actions });
    console.log(r.errors?.length ? `⚠️ ${r.done.length} fait, ${r.errors.length} en échec : ${r.errors.join(" ; ")}` : `✅ C'est fait${r.done?.length ? ` : ${r.done.join(", ")}` : ""}.`);
  } else if (c.type === "automation") {
    const a = await api("POST", "/api/automations", c.draft);
    console.log(`✅ Scénario créé et activé : « ${a.name} ».`);
  } else if (c.type === "boiler-alert") {
    await api("PUT", "/api/boiler/alert", c.alert);
    console.log("✅ Alerte chaudière réglée.");
  }
  writeFileSync(LAST, JSON.stringify({ ...last, cards: [] }));
}

async function prise(nom, etatVoulu) {
  if (!nom || !/^(on|off)$/i.test(etatVoulu ?? "")) fail("Usage : neohome.mjs prise \"<nom>\" on|off");
  const devices = await api("GET", "/api/devices");
  const q = norm(nom);
  const list = devices.filter((d) => ["plug", "switch", "light", "boiler-plug"].includes(d.kind));
  const d = list.find((x) => norm(x.name) === q) ?? list.find((x) => norm(x.name).includes(q) || q.includes(norm(x.name)));
  if (!d) fail(`Prise introuvable : « ${nom} ». Prises : ${list.map((x) => x.name).join(", ")}`);
  if (d.kind === "boiler-plug" && /^off$/i.test(etatVoulu)) fail("La chaudière ne se coupe pas par ce raccourci : passe par « dis \"coupe la chaudière\" » pour avoir la confirmation.");
  await api("POST", `/api/devices/${d.id}/command`, { action: "power", value: /^on$/i.test(etatVoulu), confirm: true });
  console.log(`✅ ${d.name} : ${/^on$/i.test(etatVoulu) ? "allumée" : "coupée"}.`);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "etat" || cmd === "état") await etat();
else if (cmd === "dis") await dis(args.join(" "));
else if (cmd === "fais") await fais(Number(args[0] ?? 1));
else if (cmd === "prise") await prise(args[0], args[1]);
else {
  console.log("Usage : neohome.mjs etat | dis \"<phrase>\" | fais [n] | prise \"<nom>\" on|off");
  process.exit(cmd ? 1 : 0);
}
