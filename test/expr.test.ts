import { describe, expect, it } from "vitest";
import { ExprError, parse, refsOf, run } from "../src/expr.js";

const values: Record<string, unknown> = { "salon.temperature": 19, "cuisine.temperature": 17, "outside.temperature": 4, "plug.on": true, "boiler.health": "ok" };
const ctx = {
  read: (d: string, k: string) => values[`${d}.${k}`],
  before: (d: string, k: string, m: number) => (d === "salon" && m === 60 ? 18.2 : null),
  age: (d: string) => (d === "salon" ? 12 : null),
};

describe("expressions", () => {
  it("calcule moyennes, comparaisons et logique en français", () => {
    expect(run("moyenne({salon.temperature}, {cuisine.temperature})", ctx)).toBe(18);
    expect(run("moyenne({salon.temperature}, {cuisine.temperature}) < 18.5 et {outside.temperature} < 5", ctx)).toBe(true);
    expect(run("non {plug.on} ou 1 + 2 * 3 == 7", ctx)).toBe(true);
    expect(run("si({plug.on}, \"marche\", \"arrêt\")", ctx)).toBe("marche");
    expect(run("{boiler.health} == 'ok'", ctx)).toBe(true);
    expect(run("arrondi(10 / 3, 1)", ctx)).toBe(3.3);
    expect(run("entre({salon.temperature}, 18, 20)", ctx)).toBe(true);
    expect(run("-(2 - 5)", ctx)).toBe(3);
  });

  it("tendance et âge d'une valeur", () => {
    expect(run("arrondi(tendance({salon.temperature}, 60), 1)", ctx)).toBe(0.8);
    expect(run("age({salon.temperature}) > 10", ctx)).toBe(true);
    expect(run("tendance({cuisine.temperature}, 60)", ctx)).toBeNull();
  });

  it("valeur absente : null, jamais une exception", () => {
    expect(run("{inconnu.temperature} + 1", ctx)).toBeNull();
    expect(run("{inconnu.temperature} < 5", ctx)).toBeNull();
    expect(run("1 / 0", ctx)).toBeNull();
  });

  it("erreurs claires", () => {
    expect(() => parse("moyenne(")).toThrow(ExprError);
    expect(() => parse("foo(1)")).toThrow(/Fonction inconnue/);
    expect(() => parse("{salon}")).toThrow(/appareil.clé/);
    expect(() => parse("1 +")).toThrow(/incomplète/);
    expect(() => parse("tendance(3, 60)")).toThrow(/valeur d'appareil/);
    expect(() => parse("process.exit()")).toThrow();
  });

  it("liste les références", () => {
    expect(refsOf(parse("{a.x} + moyenne({b.y}, 2)"))).toEqual([{ device: "a", key: "x" }, { device: "b", key: "y" }]);
  });
});

import { VirtualService } from "../src/virtual.js";
import { DeviceRepo } from "../src/registry/repo.js";
import { Ingest } from "../src/ingest.js";
import { Store } from "../src/store/db.js";

describe("appareils virtuels", () => {
  it("calcul : moyenne de deux pièces, recalculée et historisée ; interrupteur pilotable", async () => {
    const store = new Store(":memory:");
    const repo = new DeviceRepo(store.db);
    const room = repo.addRoom("Étage").id;
    const ingest = new Ingest(store, "zwave");
    let t = Date.UTC(2026, 9, 28, 20, 0);
    ingest.recordReading("a", "temperature", 16, t, "test");
    ingest.recordReading("b", "temperature", 17, t, "test");
    const v = new VirtualService(store, repo, ingest, () => t);
    const d = v.create({ type: "calc", name: "Moyenne étage", room, expr: "moyenne({a.temperature}, {b.temperature})", unit: "°C", label: "Température moyenne" });
    expect(store.readingsFor(d.id).find((r) => r.key === "value")?.value).toBe(16.5);
    ingest.recordReading("a", "temperature", 18, (t += 60e3), "test");
    v.compute();
    expect(store.readingsFor(d.id).find((r) => r.key === "value")?.value).toBe(17.5);
    expect(store.entities(d.id)[0]).toMatchObject({ label: "Température moyenne", unit: "°C" });
    expect(() => v.create({ type: "calc", name: "x", room, expr: "moyenne(" })).toThrow();
    const s = v.create({ type: "switch", name: "Mode invités", room });
    expect(await v.actionsFor(s)).toEqual({ power: true });
    await v.send(s, { action: "power", value: true });
    expect(store.readingsFor(s.id).find((r) => r.key === "on")?.value).toBe(true);
    expect(v.test("{a.temperature} + 1")).toMatchObject({ ok: true, value: 19 });
    expect(v.test("1 +")).toMatchObject({ ok: false });
  });
});
