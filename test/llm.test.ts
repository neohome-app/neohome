import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CHATGPT_REDIRECT, LlmAssistant, readResponsesStream } from "../src/assistant/llm.js";
import type { AssistantContext } from "../src/assistant/assistant.js";
import { Store } from "../src/store/db.js";

const ctx: AssistantContext = {
  devices: [{ id: "trv-salon", name: "Radiateur salon", kind: "trv", room: "salon" } as never],
  rooms: [{ id: "salon", name: "Salon", floor: null, sort: 0 }],
  read: (id, k) => (id === "trv-salon" && k === "temperature" ? { value: 19, time: 0 } : undefined),
  boiler: null,
  boilerAlert: {} as never,
  scenes: [{ id: "confort", name: "Confort" }],
};

type Sent = { url: string; headers: Record<string, string>; body?: string };
type Handler = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => { status?: number; json?: unknown; text?: string };

function make(handler: Handler, now = () => 1_800_000_000_000) {
  const store = new Store(":memory:");
  const sent: Sent[] = [];
  const llm = new LlmAssistant(
    store,
    async (url, init) => {
      sent.push({ url, headers: init.headers, body: init.body });
      const r = handler(url, init);
      const status = r.status ?? 200;
      return { ok: status < 300, status, json: async () => r.json, text: async () => r.text ?? JSON.stringify(r.json) };
    },
    now,
  );
  return { llm, sent, store };
}

function anthropic(answer: unknown, status = 200) {
  const m = make(() => ({ status, json: { content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }] } }));
  m.llm.save({ enabled: true, apiKey: "sk-ant-test-1234" });
  return m;
}

describe("assistant avec IA (option)", () => {
  it("masque les clés ; actif seulement avec la clé du fournisseur choisi", () => {
    const { llm } = anthropic({ text: "ok" });
    expect(llm.publicSettings().apiKey).toBe("••••1234");
    llm.save({ apiKey: "••••1234", model: "claude-sonnet-5-5" });
    expect(llm.settings().apiKey).toBe("sk-ant-test-1234");
    expect(llm.active).toBe(true);
    llm.save({ provider: "deepseek" });
    expect(llm.active).toBe(false);
    llm.save({ deepseekKey: "sk-ds-abcd" });
    expect(llm.active).toBe(true);
    expect(llm.publicSettings()).toMatchObject({ provider: "deepseek", deepseekKey: "••••abcd", deepseekModel: "deepseek-v4-flash" });
    llm.save({ provider: "chatgpt" });
    expect(llm.active).toBe(false);
  });

  it("propose des actions validées, écarte les appareils inventés", async () => {
    const { llm, sent } = anthropic({ text: "Je mets le salon à 21 °C.", actions: [{ type: "heat", deviceId: "trv-salon", setpoint: 21 }] });
    const r = await llm.ask("il fait frisquet au salon", ctx);
    expect(r.cards?.[0]).toMatchObject({ type: "actions", actions: [{ type: "heat", deviceId: "trv-salon", setpoint: 21 }] });
    expect(sent[0]!.headers["x-api-key"]).toBe("sk-ant-test-1234");
    expect(sent[0]!.body).toContain("Radiateur salon");
    const bad = anthropic({ text: "ok", actions: [{ type: "heat", deviceId: "trv-inexistant", setpoint: 21 }] });
    const r2 = await bad.llm.ask("x", ctx);
    expect(r2.cards).toEqual([]);
    expect(r2.text).toContain("écartée");
  });

  it("porte de garage : une carte à valider au doigt, jamais pour un autre appareil ; la maison est nommée", async () => {
    const withGate: AssistantContext = { ...ctx, site: "La Grange", devices: [...ctx.devices, { id: "porte", name: "Porte de garage", kind: "gate", room: "garage" } as never] };
    const { llm, sent } = anthropic({ text: "J'actionne la porte de garage.", gate: "porte" });
    const r = await llm.ask("ouvre la porte", withGate);
    expect(r.cards).toEqual([{ type: "gate", deviceId: "porte", name: "Porte de garage" }]);
    expect(sent[0]!.body).toContain("La Grange");
    const wrong = await anthropic({ text: "ok", gate: "trv-salon" }).llm.ask("ouvre", withGate);
    expect(wrong.cards).toEqual([]);
    expect(wrong.text).toContain("écartée");
  });

  it("scénario proposé validé ; réponse illisible ou erreur = échec (Gemma prend le relais)", async () => {
    const { llm } = anthropic({ text: "Tous les soirs à 22 h le salon passe à 17 °C.", automation: { name: "Salon le soir", trigger: { type: "time", at: "22:00" }, actions: [{ type: "heat", deviceId: "trv-salon", setpoint: 17 }] } });
    const r = await llm.ask("le soir baisse le salon", ctx);
    expect(r.cards?.[0]).toMatchObject({ type: "automation", title: "Salon le soir" });
    const junk = await anthropic("désolé je ne sais pas").llm.ask("x", ctx);
    expect(junk).toMatchObject({ failed: true });
    const err = await anthropic({}, 401).llm.ask("x", ctx);
    expect(err.text).toMatch(/clé/);
    expect(err.failed).toBe(true);
  });

  it("nom de l'assistant : gardé dans les réglages et donné à l'IA", async () => {
    const m = anthropic({ text: "Je suis Jarvis." });
    expect(m.llm.name).toBe("Assistant");
    m.llm.save({ name: "  Jarvis " });
    expect(m.llm.name).toBe("Jarvis");
    expect(m.llm.publicSettings().name).toBe("Jarvis");
    await m.llm.ask("qui es-tu", ctx);
    expect(JSON.parse(m.sent[0]!.body!).system).toContain("« Jarvis »");
  });

  it("DeepSeek : API compatible OpenAI, réponse JSON", async () => {
    const m = make(() => ({ json: { choices: [{ message: { content: JSON.stringify({ text: "Il fait 19 °C au salon." }) } }] } }));
    m.llm.save({ enabled: true, provider: "deepseek", deepseekKey: "sk-ds-1" });
    const r = await m.llm.ask("combien au salon", ctx);
    expect(r.text).toBe("Il fait 19 °C au salon.");
    expect(m.sent[0]!.url).toBe("https://api.deepseek.com/chat/completions");
    expect(m.sent[0]!.headers.authorization).toBe("Bearer sk-ds-1");
    expect(JSON.parse(m.sent[0]!.body!)).toMatchObject({ model: "deepseek-v4-flash", response_format: { type: "json_object" } });
    const broke = make(() => ({ status: 402, json: {} }));
    broke.llm.save({ enabled: true, provider: "deepseek", deepseekKey: "sk-ds-1" });
    expect(await broke.llm.ask("x", ctx)).toMatchObject({ failed: true, text: expect.stringMatching(/crédit/) });
  });

  it("flux de l'API Responses : réussi seulement avec response.completed", () => {
    const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
    expect(readResponsesStream(ev({ type: "response.output_text.delta", delta: "{\"te" }) + ev({ type: "response.output_text.delta", delta: "xt\":\"ok\"}" }) + ev({ type: "response.completed" }))).toEqual({ text: '{"text":"ok"}' });
    expect(readResponsesStream(ev({ type: "response.output_text.delta", delta: "abc" }))).toHaveProperty("error");
    expect(readResponsesStream(ev({ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } }))).toEqual({ error: "Limite du forfait ChatGPT atteinte pour l'instant." });
  });

  it("ChatGPT : connexion par copier-coller, identité vérifiée, jeton renouvelé, appel Responses", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
    let t = 1_800_000_000_000;
    let nonce = "";
    const idToken = (aud: string) => {
      const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const body = `${enc({ alg: "RS256", kid: "k1" })}.${enc({ iss: "https://auth.openai.com", aud, sub: "user-1", email: "chris@example.com", nonce, exp: Math.floor(t / 1000) + 3600 })}`;
      return `${body}.${sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")}`;
    };
    let refreshed = 0;
    const m = make((url, init) => {
      if (url.endsWith("/jwks.json")) return { json: { keys: [jwk] } };
      if (url.endsWith("/oauth/token")) {
        const f = new URLSearchParams(init.body);
        expect(f.get("client_id")).toBe("oaiapp_123");
        if (f.get("grant_type") === "refresh_token") {
          refreshed++;
          return { json: { access_token: "at-2", refresh_token: "rt-2", expires_in: 3600, scope: "openid chatgpt.tokens.use.direct" } };
        }
        expect(f.get("redirect_uri")).toBe(CHATGPT_REDIRECT);
        return { json: { id_token: idToken("oaiapp_123"), access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct" } };
      }
      if (url.endsWith("/models")) return { json: { models: [{ slug: "gpt-x-mini", display_name: "GPT X mini", visibility: "list" }, { slug: "cache", visibility: "hide" }] } };
      if (url.endsWith("/responses")) {
        expect(JSON.parse(init.body!)).toMatchObject({ model: "gpt-x-mini", store: false, stream: true });
        const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
        return { text: ev({ type: "response.output_text.delta", delta: JSON.stringify({ text: "Bonjour !" }) }) + ev({ type: "response.completed" }) };
      }
      return { status: 404, json: {} };
    }, () => t);

    const start = m.llm.chatgptStart();
    const q = new URL(start.url).searchParams;
    expect(q.get("client_id")).toBe("dynamic_agent_client");
    expect(q.get("agent_name_hint")).toBe("NeoHome");
    expect(q.get("ext_agent_host_id")).toMatch(/^urn:uuid:/);
    expect(q.get("code_challenge_method")).toBe("S256");
    nonce = q.get("nonce")!;
    await expect(m.llm.chatgptFinish(`${CHATGPT_REDIRECT}?code=abc&state=autre&client_id=oaiapp_123`)).rejects.toThrow(/ne correspond pas/);
    const done = await m.llm.chatgptFinish(`${CHATGPT_REDIRECT}?code=abc&state=${q.get("state")}&client_id=oaiapp_123&scope=openid`);
    expect(done).toMatchObject({ provider: "chatgpt", enabled: true, chatgpt: { connected: true, email: "chris@example.com", model: "gpt-x-mini" } });
    expect(JSON.stringify(m.llm.publicSettings())).not.toContain("rt-1");
    expect(m.llm.active).toBe(true);

    t += 2 * 3600_000; // jeton expiré : renouvelé avant l'appel
    const r = await m.llm.ask("bonjour", ctx);
    expect(r.text).toBe("Bonjour !");
    expect(refreshed).toBe(1);
    expect(m.llm.settings().chatgpt.refreshToken).toBe("rt-2");

    // Reconnexion : on réutilise l'identifiant client attribué
    expect(new URL(m.llm.chatgptStart().url).searchParams.get("client_id")).toBe("oaiapp_123");
  });

  it("ChatGPT : un jeton d'identité falsifié est refusé", async () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
    let nonce = "";
    const m = make((url) => {
      if (url.endsWith("/jwks.json")) return { json: { keys: [jwk] } };
      const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const body = `${enc({ alg: "RS256", kid: "k1" })}.${enc({ iss: "https://auth.openai.com", aud: "oaiapp_1", sub: "x", nonce, exp: 9_999_999_999 })}`;
      return { json: { id_token: `${body}.${sign("RSA-SHA256", Buffer.from(body), other.privateKey).toString("base64url")}`, access_token: "a", refresh_token: "r", scope: "chatgpt.tokens.use.direct" } };
    });
    const q = new URL(m.llm.chatgptStart().url).searchParams;
    nonce = q.get("nonce")!;
    await expect(m.llm.chatgptFinish(`${CHATGPT_REDIRECT}?code=c&state=${q.get("state")}&client_id=oaiapp_1`)).rejects.toThrow(/invalide/);
    expect(m.llm.active).toBe(false);
  });
});
