import { createHash, createPublicKey, randomBytes, randomUUID, verify as cryptoVerify } from "node:crypto";
import { z } from "zod";
import { AutoAction, AutomationInput } from "../automation/engine.js";
import type { Store } from "../store/db.js";
import type { AssistantContext, Card, Reply } from "./assistant.js";

/**
 * Assistant avec IA, en option : appelé seulement quand l'assistant à règles n'a pas compris.
 * L'IA ne fait que proposer (réponse, actions ou scénario au format NeoHome) ; tout est vérifié
 * par les mêmes schémas que l'interface, et rien n'est exécuté sans validation de l'utilisateur.
 * Ce qui part chez le fournisseur : la phrase, et la liste des pièces / appareils / valeurs.
 */

export const PROVIDERS = ["anthropic", "deepseek", "chatgpt"] as const;
export type Provider = (typeof PROVIDERS)[number];

const ChatGpt = z.object({
  /** Identifiant stable de cette installation auprès d'OpenAI (ext_agent_host_id). */
  hostId: z.string().default(""),
  /** Identifiant client attribué par OpenAI à la première connexion. */
  clientId: z.string().default(""),
  email: z.string().default(""),
  subject: z.string().default(""),
  idToken: z.string().default(""),
  accessToken: z.string().default(""),
  refreshToken: z.string().default(""),
  expiresAt: z.number().default(0),
  scopes: z.array(z.string()).default([]),
  model: z.string().max(120).default(""),
});

export const LlmSettings = z.object({
  /** Nom de l'assistant (« Jarvis »…) ; vide : « Assistant ». */
  name: z.string().trim().max(30).default(""),
  enabled: z.boolean().default(false),
  provider: z.enum(PROVIDERS).default("anthropic"),
  /** Clé Anthropic (Claude). */
  apiKey: z.string().max(300).default(""),
  model: z.string().max(80).default("claude-sonnet-5-5"),
  deepseekKey: z.string().max(300).default(""),
  deepseekModel: z.string().max(80).default("deepseek-v4-flash"),
  chatgpt: ChatGpt.default({}),
});
export type LlmSettings = z.infer<typeof LlmSettings>;

type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

const Answer = z.object({
  text: z.string().min(1).max(6000),
  actions: z.array(z.unknown()).max(20).optional(),
  automation: z.unknown().optional(),
  gate: z.string().optional(),
});

/* ---------- Connexion ChatGPT (Sign in with ChatGPT, usage du forfait) ---------- */
const AUTH = "https://auth.openai.com";
const AUTHORIZE = `${AUTH}/api/accounts/authorize`;
const TOKEN = `${AUTH}/api/accounts/oauth/token`;
const API = "https://api.openai.com/v1";
/** Retour imposé sur 127.0.0.1 : le navigateur affiche une erreur, l'adresse est recopiée dans NeoHome. */
export const CHATGPT_REDIRECT = "http://127.0.0.1:1455/auth/callback";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;

const b64url = (b: Buffer) => b.toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwtPart = (t: string, i: number) => JSON.parse(Buffer.from(t.split(".")[i] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;

export type LlmResult = Reply & { failed?: boolean };

interface Pending {
  state: string;
  nonce: string;
  verifier: string;
  clientId: string;
  at: number;
}

export class LlmAssistant {
  private pending: Pending | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(
    private readonly store: Store,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
    private readonly now: () => number = Date.now,
  ) {}

  settings(): LlmSettings {
    return LlmSettings.parse(this.store.setting<unknown>("assistant.llm", {}));
  }
  private write(s: LlmSettings) {
    this.store.setSetting("assistant.llm", LlmSettings.parse(s));
  }
  publicSettings() {
    const s = this.settings();
    const mask = (k: string) => (k ? `••••${k.slice(-4)}` : "");
    const c = s.chatgpt;
    return {
      name: s.name,
      enabled: s.enabled,
      provider: s.provider,
      apiKey: mask(s.apiKey),
      model: s.model,
      deepseekKey: mask(s.deepseekKey),
      deepseekModel: s.deepseekModel,
      chatgpt: { connected: this.chatgptConnected(s), email: c.email, model: c.model },
    };
  }
  save(input: unknown) {
    const cur = this.settings();
    const raw = (input ?? {}) as Record<string, unknown>;
    const secret = (v: unknown, old: string) => (typeof v === "string" && !v.startsWith("••••") ? v.trim() : old);
    const next: LlmSettings = {
      ...cur,
      name: typeof raw.name === "string" ? raw.name.trim().slice(0, 30) : cur.name,
      enabled: typeof raw.enabled === "boolean" ? raw.enabled : cur.enabled,
      provider: PROVIDERS.includes(raw.provider as Provider) ? (raw.provider as Provider) : cur.provider,
      apiKey: secret(raw.apiKey, cur.apiKey),
      model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : cur.model,
      deepseekKey: secret(raw.deepseekKey, cur.deepseekKey),
      deepseekModel: typeof raw.deepseekModel === "string" && raw.deepseekModel.trim() ? raw.deepseekModel.trim() : cur.deepseekModel,
      chatgpt: { ...cur.chatgpt },
    };
    const cg = raw.chatgpt as { model?: unknown } | undefined;
    if (cg && typeof cg.model === "string") next.chatgpt.model = cg.model.trim();
    this.write(next);
    return this.publicSettings();
  }
  private chatgptConnected(s = this.settings()) {
    return Boolean(s.chatgpt.refreshToken && s.chatgpt.clientId && s.chatgpt.scopes.includes(PLAN_SCOPE));
  }
  /** Nom affiché et prononcé par l'assistant. */
  get name(): string {
    return this.settings().name || "Assistant";
  }

  get active() {
    const s = this.settings();
    if (!s.enabled) return false;
    if (s.provider === "anthropic") return Boolean(s.apiKey);
    if (s.provider === "deepseek") return Boolean(s.deepseekKey);
    return this.chatgptConnected(s);
  }

  /** 1re étape : l'adresse de connexion ChatGPT à ouvrir dans le navigateur. */
  chatgptStart(): { url: string; redirect: string } {
    const s = this.settings();
    if (!s.chatgpt.hostId) {
      s.chatgpt.hostId = `urn:uuid:${randomUUID()}`;
      this.write(s);
    }
    const p: Pending = {
      state: b64url(randomBytes(24)),
      nonce: b64url(randomBytes(24)),
      verifier: b64url(randomBytes(48)),
      clientId: s.chatgpt.clientId || "dynamic_agent_client",
      at: this.now(),
    };
    this.pending = p;
    const q = new URLSearchParams({
      client_id: p.clientId,
      ext_agent_host_id: s.chatgpt.hostId,
      response_type: "code",
      redirect_uri: CHATGPT_REDIRECT,
      scope: SCOPES,
      resource: API,
      state: p.state,
      nonce: p.nonce,
      code_challenge_method: "S256",
      code_challenge: b64url(createHash("sha256").update(p.verifier).digest()),
    });
    if (!s.chatgpt.clientId) q.set("agent_name_hint", "NeoHome");
    if (s.chatgpt.idToken) q.set("id_token_hint", s.chatgpt.idToken);
    return { url: `${AUTHORIZE}?${q.toString()}`, redirect: CHATGPT_REDIRECT };
  }

  /** 2e étape : l'adresse (127.0.0.1…) sur laquelle le navigateur est tombé, recopiée par l'utilisateur. */
  async chatgptFinish(pasted: string) {
    const p = this.pending;
    if (!p || this.now() - p.at > 15 * 60_000) throw new Error("La connexion a expiré : recommence avec « Continuer avec ChatGPT ».");
    let u: URL;
    try {
      u = new URL(pasted.trim());
    } catch {
      throw new Error("Colle l'adresse complète affichée par le navigateur (elle commence par http://127.0.0.1).");
    }
    const q = u.searchParams;
    if (q.get("state") !== p.state) throw new Error("Cette adresse ne correspond pas à la dernière connexion : recommence.");
    if (q.get("error")) {
      this.pending = null;
      throw new Error(q.get("error") === "access_denied" ? "Connexion refusée dans ChatGPT." : `ChatGPT a répondu : ${q.get("error")}`);
    }
    const code = q.get("code");
    if (!code) throw new Error("Il manque le code dans l'adresse collée.");
    const issued = q.get("client_id");
    let clientId = p.clientId;
    if (p.clientId === "dynamic_agent_client") {
      if (!issued) throw new Error("ChatGPT n'a pas terminé l'inscription de NeoHome : recommence.");
      clientId = issued;
    } else if (issued && issued !== p.clientId) throw new Error("Réponse inattendue de ChatGPT (identifiant différent) : recommence.");
    const res = await this.fetcher(TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code, code_verifier: p.verifier, redirect_uri: CHATGPT_REDIRECT, resource: API }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    this.pending = null;
    if (!res.ok) throw new Error(`ChatGPT a refusé la connexion (erreur ${res.status}) : recommence.`);
    const t = (await res.json()) as { id_token?: string; access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
    if (!t.id_token || !t.access_token || !t.refresh_token) throw new Error("Réponse incomplète de ChatGPT : recommence.");
    const claims = await this.verifyIdToken(t.id_token, clientId, p.nonce);
    const scopes = (t.scope ?? q.get("scope") ?? "").split(/[\s+]+/).filter(Boolean);
    const s = this.settings();
    if (s.chatgpt.subject && s.chatgpt.subject !== claims.sub && s.chatgpt.refreshToken) {
      // Autre compte : on remplace (l'utilisateur l'a choisi), le modèle sera rechoisi.
      s.chatgpt.model = "";
    }
    s.chatgpt = {
      ...s.chatgpt,
      clientId,
      email: typeof claims.email === "string" ? claims.email : "",
      subject: String(claims.sub ?? ""),
      idToken: t.id_token,
      accessToken: t.access_token,
      refreshToken: t.refresh_token,
      expiresAt: this.now() + (t.expires_in ?? 3600) * 1000,
      scopes,
    };
    s.provider = "chatgpt";
    s.enabled = true;
    this.write(s);
    if (!scopes.includes(PLAN_SCOPE)) throw new Error("Connecté, mais l'usage du forfait ChatGPT n'a pas été autorisé (il faut un forfait Plus ou Pro, et accepter le partage).");
    if (!s.chatgpt.model) {
      const models = await this.chatgptModels().catch(() => []);
      if (models[0]) {
        const s2 = this.settings();
        s2.chatgpt.model = models[0].slug;
        this.write(s2);
      }
    }
    return this.publicSettings();
  }

  private async verifyIdToken(token: string, clientId: string, nonce: string) {
    const header = jwtPart(token, 0);
    const claims = jwtPart(token, 1);
    const res = await this.fetcher(`${AUTH}/.well-known/jwks.json`, { method: "GET", headers: {}, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error("Impossible de vérifier l'identité ChatGPT pour l'instant : réessaie.");
    const jwks = (await res.json()) as { keys?: Array<Record<string, unknown>> };
    const jwk = jwks.keys?.find((k) => k.kid === header.kid);
    if (!jwk || header.alg !== "RS256") throw new Error("Identité ChatGPT non vérifiable : recommence.");
    const [h, pl, sig] = token.split(".");
    const ok = cryptoVerify("RSA-SHA256", Buffer.from(`${h}.${pl}`), createPublicKey({ key: jwk as never, format: "jwk" }), Buffer.from(sig ?? "", "base64url"));
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const exp = Number(claims.exp ?? 0) * 1000;
    if (!ok || claims.iss !== AUTH || !aud.includes(clientId) || claims.nonce !== nonce || exp < this.now() - 5 * 60_000) {
      throw new Error("Identité ChatGPT invalide : recommence.");
    }
    return claims;
  }

  /** Jeton d'accès valable (renouvelé si besoin, un seul renouvellement à la fois). */
  private async chatgptToken(): Promise<string> {
    if (this.settings().chatgpt.expiresAt - this.now() < 5 * 60_000) {
      this.refreshing ??= this.refresh().finally(() => (this.refreshing = null));
      await this.refreshing;
    }
    return this.settings().chatgpt.accessToken;
  }
  private async refresh() {
    const s = this.settings();
    const res = await this.fetcher(TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: s.chatgpt.clientId, refresh_token: s.chatgpt.refreshToken, resource: API }).toString(),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      if (res.status === 400 || res.status === 401) {
        const cur = this.settings();
        cur.chatgpt = { ...cur.chatgpt, accessToken: "", refreshToken: "", expiresAt: 0 };
        this.write(cur);
        throw new ChatGptError("La connexion ChatGPT a expiré : reconnecte-toi dans Réglages → Assistant.");
      }
      throw new ChatGptError(`ChatGPT ne répond pas pour l'instant (erreur ${res.status}).`);
    }
    const t = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
    const cur = this.settings();
    cur.chatgpt = {
      ...cur.chatgpt,
      accessToken: t.access_token ?? cur.chatgpt.accessToken,
      refreshToken: t.refresh_token ?? cur.chatgpt.refreshToken,
      expiresAt: this.now() + (t.expires_in ?? 3600) * 1000,
      scopes: t.scope ? t.scope.split(/\s+/).filter(Boolean) : cur.chatgpt.scopes,
    };
    this.write(cur);
  }

  /** Modèles proposés au compte ChatGPT connecté. */
  async chatgptModels(): Promise<Array<{ slug: string; name: string }>> {
    const res = await this.fetcher(`${API}/models`, { method: "GET", headers: { authorization: `Bearer ${await this.chatgptToken()}` }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`Liste des modèles indisponible (erreur ${res.status}).`);
    const b = (await res.json()) as { models?: Array<{ slug?: string; display_name?: string; visibility?: string }> };
    return (b.models ?? []).filter((m) => m.visibility === "list" && m.slug).map((m) => ({ slug: m.slug!, name: m.display_name ?? m.slug! }));
  }

  /** Déconnexion : révoque la session chez OpenAI (au mieux), puis efface les jetons. */
  async chatgptDisconnect() {
    const s = this.settings();
    let revoked = false;
    if (s.chatgpt.refreshToken) {
      try {
        const conf = await this.fetcher(`${AUTH}/.well-known/openid-configuration`, { method: "GET", headers: {}, signal: AbortSignal.timeout(10_000) });
        const url = ((await conf.json()) as { revocation_endpoint?: string }).revocation_endpoint;
        if (url) {
          const r = await this.fetcher(url, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: s.chatgpt.refreshToken, token_type_hint: "refresh_token", client_id: s.chatgpt.clientId }).toString(),
            signal: AbortSignal.timeout(10_000),
          });
          revoked = r.ok;
        }
      } catch {
        /* révocation non confirmée : on efface quand même */
      }
    }
    // On garde clientId et hostId pour la prochaine connexion.
    s.chatgpt = { ...s.chatgpt, idToken: "", accessToken: "", refreshToken: "", expiresAt: 0, scopes: [], email: "", subject: "" };
    this.write(s);
    return { ...this.publicSettings(), revoked };
  }

  /* ---------- Appel au fournisseur choisi ---------- */
  private async complete(system: string, user: string): Promise<{ text: string } | { error: string }> {
    const s = this.settings();
    if (s.provider === "anthropic") {
      const res = await this.fetcher("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": s.apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: s.model, max_tokens: 2500, temperature: 0, system, messages: [{ role: "user", content: user }] }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) return { error: res.status === 401 ? "La clé Claude est refusée : vérifie-la dans Réglages." : `Claude ne répond pas pour l'instant (erreur ${res.status}).` };
      const body = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
      return { text: body.content?.find((c) => c.type === "text")?.text ?? "" };
    }
    if (s.provider === "deepseek") {
      const res = await this.fetcher("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${s.deepseekKey}` },
        body: JSON.stringify({
          model: s.deepseekModel,
          max_tokens: 2500,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [{ role: "system", content: system }, { role: "user", content: user }],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        const why = res.status === 401 ? "La clé DeepSeek est refusée : vérifie-la dans Réglages." : res.status === 402 ? "Le compte DeepSeek n'a plus de crédit." : `DeepSeek ne répond pas pour l'instant (erreur ${res.status}).`;
        return { error: why };
      }
      const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      return { text: body.choices?.[0]?.message?.content ?? "" };
    }
    // ChatGPT : API Responses en flux, sans stockage chez OpenAI.
    let token: string;
    try {
      token = await this.chatgptToken();
    } catch (e) {
      return { error: (e as Error).message };
    }
    const model = s.chatgpt.model || (await this.chatgptModels().catch(() => []))[0]?.slug;
    if (!model) return { error: "Aucun modèle ChatGPT disponible pour ce compte." };
    const res = await this.fetcher(`${API}/responses`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ model, instructions: system, input: [{ role: "user", content: user }], store: false, stream: true }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      if (res.status === 401) return { error: "La connexion ChatGPT n'est plus valable : reconnecte-toi dans Réglages → Assistant." };
      if (res.status === 429) return { error: "Limite du forfait ChatGPT atteinte pour l'instant." };
      return { error: `ChatGPT ne répond pas pour l'instant (erreur ${res.status}).` };
    }
    return readResponsesStream(await res.text());
  }

  private context(ctx: AssistantContext) {
    const rooms = ctx.rooms.map((r) => ({ id: r.id, name: r.name }));
    const devices = ctx.devices.map((d) => {
      const vals: Record<string, unknown> = {};
      for (const k of ["temperature", "setpoint", "mode", "on", "battery", "powerW", "value"]) {
        const v = ctx.read(d.id, k);
        if (v !== undefined) vals[k] = v.value;
      }
      return { id: d.id, name: d.name, kind: d.kind, room: d.room, values: vals };
    });
    return { house: ctx.site ?? null, rooms, devices, scenes: ctx.scenes, outside: ctx.read("outside", "temperature")?.value ?? null };
  }

  /** `history` : les derniers échanges, pour suivre le fil (« et dans la cuisine ? »). */
  async ask(text: string, ctx: AssistantContext, history: Array<{ from: "me" | "bot"; text: string }> = []): Promise<LlmResult> {
    const system = [
      `Tu es ${this.settings().name ? `« ${this.settings().name} », ` : ""}l'assistant de NeoHome, une domotique de maison en France. Réponds en français, tutoiement, phrases courtes et simples (elles peuvent être lues à voix haute). Si on te demande qui tu es, présente-toi sous ce nom.`,
      "Tu parles de CETTE maison : « la porte », « le garage », « la lumière », « le salon »… désignent ses pièces et ses appareils (liste fournie), jamais un lieu ou un monument du même nom.",
      "Tu réponds UNIQUEMENT par un objet JSON : {\"text\": string, \"actions\"?: Action[], \"automation\"?: Scenario, \"gate\"?: deviceId}.",
      "- gate : pour ouvrir ou fermer une porte de garage (kind 'gate'), son deviceId. Elle marche par impulsion et sa position n'est pas connue : dis que tu l'actionnes (elle s'ouvre si elle est fermée, et inversement) ; elle ne part qu'après un appui sur l'écran. Jamais dans un scénario. Une seule porte de garage → c'est elle quand on dit « la porte ».",
      "- text : la réponse à afficher (question → réponse avec les valeurs fournies ; ordre ou programmation → ce que tu proposes).",
      "- actions (ordre immédiat) : éléments parmi {type:'heat', deviceId, setpoint?, mode?: 'off'|'heat'|'eco'|'boost', frost?: true} | {type:'power', deviceId, value: boolean} | {type:'scene', sceneId} | {type:'mode', mode:'home'|'away'|'frost'} | {type:'notify', message}.",
      "- automation (programmation) : {name, trigger, conditions?, actions, elseActions?, match?:'all'|'any', extraTriggers?}. trigger : {type:'time', at:'HH:MM', days:[1..7]} | {type:'threshold', deviceId, key, op:'below'|'above', value} | {type:'sun', event:'sunrise'|'sunset', offset} | {type:'tempo', colors:[1|2|3], at:'HH:MM'} | {type:'mode', to:[...]}. conditions : {type:'value', deviceId, key, op, value} | {type:'time', after, before} | {type:'days', days} | {type:'mode', is:[...]} | {type:'tempo', day:'today'|'tomorrow', colors} | {type:'sun', when:'day'|'night'}.",
      "Question qui n'a rien à voir avec la maison (histoire, culture, recette de cuisine, conseil, calcul…) : réponds volontiers et complètement dans text, sans actions, comme un assistant généraliste. Une recette : les ingrédients pour le nombre de personnes, puis les étapes numérotées, une par ligne. Ouvrir une appli de la télé n'est pas de ton ressort (la box s'en charge).",
      "N'utilise QUE les identifiants fournis (deviceId, sceneId). 'outside' est la température extérieure. Si la demande est impossible ou ambiguë, réponds seulement par text en posant une question.",
      "Jamais de texte hors du JSON.",
    ].join("\n");
    let out: { text: string } | { error: string };
    try {
      const past = history
        .slice(-8)
        .map((h) => `${h.from === "me" ? "Utilisateur" : "Assistant"} : ${h.text.slice(0, 400)}`)
        .join("\n");
      out = await this.complete(system, `Maison :\n${JSON.stringify(this.context(ctx))}\n\n${past ? `Conversation récente (pour comprendre la suite) :\n${past}\n\n` : ""}Demande : ${text}`);
    } catch (e) {
      out = { error: `L'IA ne répond pas pour l'instant (${(e as Error).name === "TimeoutError" ? "trop long" : "réseau"}).` };
    }
    if ("error" in out) return { text: out.error, failed: true };
    const raw = out.text;
    const json = raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1);
    let a: z.infer<typeof Answer>;
    try {
      a = Answer.parse(JSON.parse(json));
    } catch {
      return { text: "Je n'ai pas compris, même avec l'IA 🤔 Reformule plus simplement ?", failed: true };
    }
    const known = new Set(["outside", ...ctx.devices.map((d) => d.id)]);
    const cards: Card[] = [];
    if (a.actions?.length) {
      const acts = z.array(AutoAction).safeParse(a.actions);
      const ids = (x: AutoAction) => [...("deviceId" in x && x.deviceId ? [x.deviceId] : []), ...("deviceIds" in x ? (x.deviceIds ?? []) : [])];
      if (acts.success && acts.data.every((x) => ids(x).every((id) => known.has(id)))) cards.push({ type: "actions", title: "Proposé par l'IA", actions: acts.data, confirm: "Valider" });
    }
    if (a.automation) {
      const auto = AutomationInput.safeParse(a.automation);
      if (auto.success) cards.push({ type: "automation", title: auto.data.name, draft: auto.data, sentence: a.text });
    }
    const gate = a.gate ? ctx.devices.find((d) => d.id === a.gate && d.kind === "gate") : undefined;
    if (gate) cards.push({ type: "gate", deviceId: gate.id, name: gate.name });
    const dropped = (a.gate && !gate) || (a.actions?.length && !cards.some((c) => c.type === "actions")) || (a.automation && !cards.some((c) => c.type === "automation"));
    return { text: `${a.text}${dropped ? "\n(Une partie de la proposition de l'IA n'était pas valable et a été écartée.)" : ""}`, cards };
  }
}

class ChatGptError extends Error {}

/** Lit le flux SSE de l'API Responses : réussi seulement avec « response.completed ». */
export function readResponsesStream(sse: string): { text: string } | { error: string } {
  let text = "";
  let done = false;
  for (const line of sse.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    let ev: { type?: string; delta?: string; response?: { error?: { code?: string; message?: string } }; error?: { code?: string } };
    try {
      ev = JSON.parse(data);
    } catch {
      continue;
    }
    if (ev.type === "response.output_text.delta" && typeof ev.delta === "string") text += ev.delta;
    else if (ev.type === "response.completed") done = true;
    else if (ev.type === "response.failed" || ev.type === "error" || ev.type === "response.incomplete") {
      const code = ev.response?.error?.code ?? ev.error?.code ?? "";
      if (/usage_limit|usage_unavailable/.test(code)) return { error: "Limite du forfait ChatGPT atteinte pour l'instant." };
      return { error: ev.type === "response.incomplete" ? "Réponse de ChatGPT incomplète : réessaie." : "ChatGPT n'a pas pu répondre : réessaie." };
    }
  }
  return done ? { text } : { error: "Réponse de ChatGPT interrompue : réessaie." };
}
