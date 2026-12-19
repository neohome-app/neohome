import { describe, expect, it } from "vitest";
import { norm, respond, type AssistantContext } from "../src/assistant/assistant.js";
import { HttpEmbedder, INTENTS, IntentMatcher, type Embedder, type MatcherOptions } from "../src/assistant/intents.js";

/** Seuils adaptés au sac de mots (les vrais sont calibrés pour Gemma). */
const OPTS: MatcherOptions = { minScore: 0.6, suggestScore: 0.45, minMargin: 0.03 };
import type { Device } from "../src/devices.js";

const dev = (id: string, name: string, room: string, kind: Device["kind"] = "trv"): Device => ({ id, name, kind, room, integration: "zwave", externalId: "1", nodeId: 1, critical: kind === "boiler-plug", model: "Eurotronic Spirit" }) as Device;
const devices = [dev("trv-salon", "Radiateur salon", "salon"), dev("trv-cuisine", "Radiateur cuisine", "cuisine"), dev("plug-chaudiere", "Prise chaudière", "technique", "boiler-plug")];
const rooms = [
  { id: "salon", name: "Salon", floor: "Rez-de-chaussée", sort: 0 },
  { id: "cuisine", name: "Cuisine", floor: "Rez-de-chaussée", sort: 1 },
  { id: "technique", name: "Technique", floor: null, sort: 2 },
];
const values: Record<string, unknown> = { "trv-salon.temperature": 19.5, "trv-salon.setpoint": 20, "trv-cuisine.temperature": 21, "outside.temperature": 6.2, "trv-salon.battery": 15 };
const ctx: AssistantContext = {
  devices,
  rooms,
  read: (d, k) => (values[`${d}.${k}`] === undefined ? undefined : { value: values[`${d}.${k}`], time: Date.now() - 60_000 }),
  boiler: { verdict: "Elle fonctionne.", burnerOn: true, watts: 205, powered: true, today: { cycles: 3, burnMinutes: 40, avgCycleMinutes: 13, failedIgnitions: 0 }, health: "ok" } as never,
  boilerAlert: { enabled: false, hours: 2, onlyWhenDemand: true, noPower: true },
  scenes: [{ id: "confort", name: "Confort" }],
};

/** Gemma de test : sac de mots (déterministe), assez pour vérifier la mécanique. */
class BagOfWords implements Embedder {
  calls = 0;
  down = false;
  async embed(texts: string[]) {
    this.calls++;
    if (this.down) return null;
    return texts.map((t) => {
      const v = new Array<number>(512).fill(0);
      for (const w of norm(t.replace(/^task:.*?query: /, "")).split(" ")) {
        if (w.length < 3) continue;
        let h = 0;
        for (const c of w) h = (h * 31 + c.charCodeAt(0)) % 512;
        v[h]! += 1;
      }
      return v;
    });
  }
}

describe("assistant : chaque phrase du catalogue est comprise par les règles", () => {
  for (const intent of INTENTS.filter((i) => !i.ignore)) {
    it(intent.id, () => {
      const phrase = intent.rooms ? `${intent.canonical.replace(/\s*\?$/, "")} — Salon${intent.canonical.endsWith("?") ? " ?" : ""}` : intent.canonical;
      expect(respond(phrase, ctx).text).not.toMatch(/^Je n'ai pas compris/);
    });
  }
});

describe("assistant : compréhension locale (Gemma)", () => {
  it("« on se les gèle au salon » → monter le salon d'un degré, avec validation", async () => {
    const m = new IntentMatcher(new BagOfWords(), OPTS);
    const r = await m.resolve("on se les gèle au salon", ctx);
    expect(r?.text).toMatch(/^J'ai compris : « j'ai froid — Salon »/);
    expect(r?.cards?.[0]).toMatchObject({ type: "actions", actions: [{ type: "heat", deviceId: "trv-salon", mode: "heat", setpoint: 21 }] });
  });

  it("garde la pièce donnée en réponse à une question", async () => {
    const m = new IntentMatcher(new BagOfWords(), OPTS);
    const r = await m.resolve("c'est une glacière", ctx, "salon");
    expect(r?.text).toMatch(/— Salon/);
  });

  it("hors sujet → rien (les règles ou l'IA en ligne gardent la main)", async () => {
    const m = new IntentMatcher(new BagOfWords(), OPTS);
    expect(await m.resolve("recette de la tarte tatin", ctx)).toBeNull();
  });

  it("phrase hors sujet attirée par l'intention « hors-sujet » → null", async () => {
    const m = new IntentMatcher(new BagOfWords(), OPTS);
    expect((await m.match("raconte-moi une blague"))?.intent.id).toBe("hors-sujet");
    expect(await m.resolve("raconte-moi une blague", ctx)).toBeNull();
  });

  it("score moyen → « tu voulais dire… ? » avec la phrase à cliquer", async () => {
    const m = new IntentMatcher(new BagOfWords(), { minScore: 0.99, suggestScore: 0.1, minMargin: 0 });
    const r = await m.resolve("on se les gèle au salon", ctx);
    expect(r?.text).toMatch(/Tu voulais dire « j'ai froid — Salon »/);
    expect(r?.suggestions).toEqual(["j'ai froid — Salon"]);
    expect(respond(r!.suggestions![0]!, ctx).cards?.[0]?.type).toBe("actions");
  });

  it("serveur Gemma absent → null, puis réessaie quand il revient", async () => {
    const e = new BagOfWords();
    e.down = true;
    const m = new IntentMatcher(e, OPTS);
    expect(await m.resolve("on se les gèle au salon", ctx)).toBeNull();
    expect(await m.warmup()).toBe(false);
    e.down = false;
    expect(await m.warmup()).toBe(true);
    expect(await m.resolve("on se les gèle au salon", ctx)).not.toBeNull();
  });

  it("le catalogue n'est calculé qu'une fois", async () => {
    const e = new BagOfWords();
    const m = new IntentMatcher(e, OPTS);
    await m.resolve("on étouffe", ctx);
    await m.resolve("on part en week-end", ctx);
    expect(e.calls).toBe(3); // catalogue + 2 phrases
  });
});

describe("HttpEmbedder (llama.cpp, API OpenAI)", () => {
  it("découpe en lots de 32 et remet les vecteurs dans l'ordre", async () => {
    const bodies: string[] = [];
    const e = new HttpEmbedder("http://embed:8080/", async (url, init) => {
      expect(url).toBe("http://embed:8080/v1/embeddings");
      bodies.push(init.body);
      const input = (JSON.parse(init.body) as { input: string[] }).input;
      return { ok: true, json: async () => ({ data: input.map((t, index) => ({ index, embedding: [Number(t)] })).reverse() }) };
    });
    const out = await e.embed(Array.from({ length: 40 }, (_, i) => String(i)));
    expect(bodies).toHaveLength(2);
    expect(out?.map((v) => v[0])).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });

  it("erreur réseau ou réponse incomplète → null", async () => {
    expect(await new HttpEmbedder("http://x", async () => { throw new Error("ECONNREFUSED"); }).embed(["a"])).toBeNull();
    expect(await new HttpEmbedder("http://x", async () => ({ ok: false, json: async () => ({}) })).embed(["a"])).toBeNull();
    expect(await new HttpEmbedder("http://x", async () => ({ ok: true, json: async () => ({ data: [] }) })).embed(["a"])).toBeNull();
  });
});
