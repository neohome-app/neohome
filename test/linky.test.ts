import { describe, expect, it } from "vitest";
import { LINKY_DEVICE, LinkyService, parseEnedisDate, parseV2, toBase } from "../src/energy/linky.js";
import { Store } from "../src/store/db.js";

const daily = (from: string, n: number, wh = 12000) => ({
  grandeur: [{ grandeurMetier: "CONS", unite: "Wh", points: Array.from({ length: n }, (_, i) => ({ d: new Date(Date.parse(`${from}T12:00:00Z`) + i * 864e5).toISOString().slice(0, 10), v: String(wh + i) })) }],
});

function fakeFetch(log: string[], status = 200) {
  return async (url: string, init: { headers: Record<string, string> }) => {
    log.push(url);
    expect(init.headers.Authorization).toBe(`Bearer ${"x".repeat(30)}`);
    expect(init.headers["User-Agent"]).toMatch(/NeoHome/);
    const type = url.split("/api/")[1]!.split("?")[0];
    const q = new URLSearchParams(url.split("?")[1]);
    let body: unknown = {};
    if (type === "consommation_quotidienne") body = daily(q.get("dateDebut")!, 3);
    if (type === "puissance_conso_max_quotidienne") body = { grandeur: [{ unite: "VA", points: [{ d: "2026-10-27", v: 6120 }] }] };
    if (type === "courbe_de_charge_consommation") body = { grandeur: [{ unite: "W", points: [{ d: "2026-10-27 00:30:00", v: "752" }, { d: "2026-10-27T01:00:00+01:00", v: 346 }] }] };
    if (type === "index_consommation")
      body = { contexte: [{ grandeur: [{ unite: "Wh", calendrier: [{ classeTemporelle: [{ libelleClasseTemporelle: "Heures creuses", valeur: [{ d: "2026-10-27", v: 1234000 }] }, { libelleClasseTemporelle: "Heures pleines", valeur: [{ d: "2026-10-27", v: 2345000 }] }] }] }] }] };
    return { ok: status === 200, status, json: async () => body, text: async () => "" };
  };
}

describe("Linky (Conso API, Mesure synchrone V2)", () => {
  it("lit les dates Enedis à l'heure de Paris", () => {
    expect(new Date(parseEnedisDate("2026-10-20 00:30:00")).toISOString()).toBe("2026-10-19T22:30:00.000Z"); // été (UTC+2)
    expect(new Date(parseEnedisDate("2026-10-27 00:30:00")).toISOString()).toBe("2026-10-26T23:30:00.000Z"); // hiver depuis le 25/10
    expect(new Date(parseEnedisDate("2026-11-02 08:00:00")).toISOString()).toBe("2026-11-02T07:00:00.000Z"); // hiver (UTC+1)
    expect(new Date(parseEnedisDate("2026-10-27T01:00:00+01:00")).toISOString()).toBe("2026-10-27T00:00:00.000Z");
    expect(toBase(1.5, "kWh")).toBe(1500);
  });

  it("aplatit séries et index par cadran", () => {
    const s = parseV2({ contexte: [{ grandeur: [{ unite: "Wh", calendrier: [{ classeTemporelle: [{ libelleClasseTemporelle: "HC", valeur: [{ d: "2026-10-27", v: "10" }] }] }], cadranTotalisateur: { valeur: [{ d: "2026-10-27", v: 30 }] } }] }] });
    expect(s.map((x) => [x.name, x.points[0]!.v])).toEqual([["HC", 10], ["Total", 30]]);
  });

  it("refuse un PRM ou un jeton invalide, puis relève un an d'historique la première fois", async () => {
    const store = new Store(":memory:");
    const log: string[] = [];
    const now = Date.parse("2026-10-28T08:30:00Z");
    const svc = new LinkyService(store, fakeFetch(log), () => now, async () => {});
    await expect(svc.configure({ prm: "123", token: "x".repeat(30) })).rejects.toThrow(/14 chiffres/);
    await svc.configure({ prm: "1234 5678 9012 34", token: "x".repeat(30) });
    expect(svc.config()?.prm).toBe("12345678901234");
    log.length = 0;
    await svc.pull();
    expect(log[0]).toMatch(/consommation_quotidienne\?pointId=12345678901234&dateDebut=2025-10-28&dateFin=2026-10-28/);
    expect(log.filter((u) => u.includes("courbe_de_charge")).length).toBe(5); // 5 semaines par tranches de 7 jours
    expect(store.historyPoints(LINKY_DEVICE, "powerW", 0)).toHaveLength(2);
    expect(store.extra<Record<string, { wh: number }>>("linky.index")?.value["Heures creuses"]?.wh).toBe(1234000);
    expect(svc.status()).toMatchObject({ backfilled: true, lastError: null });
    // Ensuite : seulement les derniers jours
    log.length = 0;
    await svc.pull();
    expect(log.filter((u) => u.includes("courbe_de_charge")).length).toBe(1);
    expect(log[0]).toMatch(/dateDebut=2026-10-14/);
  });

  it("jeton refusé : message clair, statut en erreur", async () => {
    const store = new Store(":memory:");
    store.setSetting("linky.config", { prm: "12345678901234", token: "x".repeat(30) });
    const svc = new LinkyService(store, fakeFetch([], 401), () => Date.now(), async () => {});
    await expect(svc.pull()).rejects.toThrow(/refais l'autorisation/);
    expect(svc.status().lastError).toMatch(/Jeton refusé/);
  });

  it("résumé : veille, mois en cours, année", () => {
    const store = new Store(":memory:");
    store.setSetting("linky.config", { prm: "12345678901234", token: "x".repeat(30) });
    const p = (d: string, wh: number) => [Date.parse(`${d}T12:00:00Z`), wh] as [number, number];
    store.upsertHistory(LINKY_DEVICE, "dailyWh", [p("2025-10-05", 9000), p("2026-09-30", 10000), p("2026-10-01", 11000), p("2026-10-27", 12500)]);
    const svc = new LinkyService(store, fakeFetch([]), () => Date.parse("2026-10-28T09:00:00Z"));
    const s = svc.summary();
    expect(s.lastDay).toEqual({ day: "2026-10-27", kWh: 12.5 });
    expect(s.monthKWh).toBe(23.5);
    expect(s.yearKWh).toBe(33.5);
    expect(s.sameMonthLastYearKWh).toBe(9);
    expect(s.prm).toBe("1234 •••• •••• 34");
  });

  it("relève quotidienne : seulement dans la fenêtre du matin, tant que la veille manque", async () => {
    const store = new Store(":memory:");
    store.setSetting("linky.config", { prm: "12345678901234", token: "x".repeat(30) });
    store.setSetting("linky.minute", 20);
    store.setSetting("linky.status", { backfilled: true, lastDay: "2026-10-26" });
    let now = Date.parse("2026-10-28T06:10:00Z"); // 7 h 10 à Paris (hiver) → trop tôt
    const log: string[] = [];
    const svc = new LinkyService(store, fakeFetch(log), () => now, async () => {});
    expect(await svc.tick()).toBe(false);
    now = Date.parse("2026-10-28T07:25:00Z"); // 8 h 25
    expect(await svc.tick()).toBe(true);
    expect(await svc.tick()).toBe(false); // veille maintenant présente
  });
});
