import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../src/store/db.js";
import { canonicalUrl, connectProject, explainTuyaCode, listProjectDevices, signOpenApi, type TuyaProject } from "../src/wifi/tuyaProject.js";
import { TuyaHub } from "../src/wifi/tuyaHub.js";

const ID = "abcdefghij0123456789";
const SECRET = "0123456789abcdef0123456789abcdef";

type Call = { url: string; headers: Record<string, string> };

/** Un faux cloud Tuya : le projet n'existe qu'en Europe centrale. */
function fakeCloud(pages: Array<{ devices: Array<Record<string, unknown>>; has_more?: boolean; last_row_key?: string }>, details: Record<string, Record<string, unknown>> = {}) {
  const calls: Call[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    const ok = (result: unknown) => new Response(JSON.stringify({ success: true, result }));
    const ko = (code: number, msg: string) => new Response(JSON.stringify({ success: false, code, msg }));
    if (!url.startsWith("https://openapi.tuyaeu.com")) return ko(1005, "clientId is invalid");
    if (headers.client_id !== ID) return ko(1004, "sign invalid");
    if (url.includes("/v1.0/token")) return ok({ access_token: "TOKEN", expire_time: 7200, uid: "u1" });
    if (headers.access_token !== "TOKEN") return ko(1010, "token invalid");
    if (url.includes("/v1.0/iot-01/associated-users/devices")) {
      const n = calls.filter((c) => c.url.includes("associated-users")).length - 1;
      return ok(pages[n] ?? { devices: [] });
    }
    const m = url.match(/\/v1\.0\/devices\/(\w+)$/);
    if (m && details[m[1]!]) return ok(details[m[1]!]);
    return ko(1108, "uri path invalid");
  }) as typeof fetch;
  return { f, calls };
}

describe("projet Tuya (méthode officielle)", () => {
  it("signe comme la documentation Tuya : HMAC-SHA256 en majuscules, paramètres triés", () => {
    expect(canonicalUrl("/v1.0/token", { grant_type: "1" })).toBe("/v1.0/token?grant_type=1");
    expect(canonicalUrl("/x", { b: "2", a: "1" })).toBe("/x?a=1&b=2");
    const sign = signOpenApi({ accessId: ID, secret: SECRET, t: "1700000000000", nonce: "n", method: "GET", url: "/v1.0/token?grant_type=1" });
    const empty = createHash("sha256").update("").digest("hex");
    const expected = createHmac("sha256", SECRET).update(`${ID}1700000000000nGET\n${empty}\n\n/v1.0/token?grant_type=1`).digest("hex").toUpperCase();
    expect(sign).toBe(expected);
  });

  it("trouve seul le centre de données du projet", async () => {
    const { f, calls } = fakeCloud([]);
    const p = await connectProject(` ${ID} `, SECRET, { fetch: f, now: () => 1000 });
    expect(p).toMatchObject({ kind: "project", accessId: ID, region: "eu", accessToken: "TOKEN", expiresAt: 1000 + 7200_000 });
    expect(calls[0]!.headers.sign).toMatch(/^[0-9A-F]{64}$/);
  });

  it("des identifiants mal recopiés donnent un message clair, sans faire le tour du monde", async () => {
    await expect(connectProject("court", SECRET)).rejects.toThrow(/Access ID/);
    const { f, calls } = fakeCloud([]);
    await expect(connectProject("zzzzzzzzzzzzzzzzzzzz", SECRET, { fetch: f })).rejects.toThrow();
    expect(calls.length).toBeLessThanOrEqual(6);
    expect(explainTuyaCode(28841105, "No permissions")).toMatch(/IoT Core/);
    expect(explainTuyaCode(28841002, "subscription expired")).toMatch(/prolonge/);
  });

  it("lit toutes les pages d'appareils et va chercher une clé manquante", async () => {
    const { f } = fakeCloud(
      [
        { devices: [{ id: "a1", name: "Prise", local_key: "0123456789abcdef", category: "cz", product_name: "Prise LSC", online: true }], has_more: true, last_row_key: "k1" },
        { devices: [{ id: "b2", name: "Ampoule", category: "dj" }, { id: "c3", name: "Capteur", sub: true }], has_more: false },
      ],
      { b2: { id: "b2", local_key: "fedcba9876543210" } },
    );
    const p: TuyaProject = { kind: "project", accessId: ID, accessSecret: SECRET, endpoint: "https://openapi.tuyaeu.com", region: "eu", accessToken: "TOKEN", expiresAt: Date.now() + 3_600_000 };
    const list = await listProjectDevices(p, { fetch: f });
    expect(list.map((d) => [d.id, d.localKey, d.sub])).toEqual([
      ["a1", "0123456789abcdef", false],
      ["b2", "fedcba9876543210", false],
      ["c3", "", true],
    ]);
  });
});

describe("hub Tuya relié par projet", () => {
  const stops: Array<() => void> = [];
  afterEach(() => stops.splice(0).forEach((s) => s()));

  it("relie le projet et ne montre jamais le secret", async () => {
    const { f } = fakeCloud([{ devices: [{ id: "a1", name: "Prise", local_key: "0123456789abcdef" }] }]);
    const store = new Store(":memory:");
    const h = new TuyaHub({ store, fetch: f });
    stops.push(() => h.stop());
    const st = await h.linkProject(ID, SECRET);
    expect(st).toMatchObject({ connected: true, error: null });
    expect(st.username).toMatch(/Europe centrale/);
    expect(st.devices.map((d) => d.name)).toEqual(["Prise"]);
    expect(JSON.stringify(st)).not.toContain(SECRET);
    // Gardé d'un démarrage à l'autre.
    const again = new TuyaHub({ store, fetch: f });
    stops.push(() => again.stop());
    expect(again.state().connected).toBe(true);
  });

  it("un projet sans appareil dit quoi faire (relier l'appli Smart Life)", async () => {
    const { f } = fakeCloud([{ devices: [] }]);
    const h = new TuyaHub({ store: new Store(":memory:"), fetch: f });
    stops.push(() => h.stop());
    const st = await h.linkProject(ID, SECRET);
    expect(st.connected).toBe(true);
    expect(st.error).toMatch(/étape 3/);
  });
});
