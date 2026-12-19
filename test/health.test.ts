import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Device } from "../src/devices.js";
import { backupDirsFor, findLastBackup, healthReport, type HealthDeps } from "../src/health/report.js";
import { Store } from "../src/store/db.js";

const H = 3600e3;
const NOW = Date.UTC(2026, 9, 28, 12, 0);
const dev = (id: string, nodeId: number, model = "Eurotronic Spirit", kind: Device["kind"] = "trv"): Device =>
  ({ id, name: `Vanne ${id}`, kind, room: id, integration: "zwave", externalId: String(nodeId), nodeId, model, critical: false }) as Device;
const rooms = ["salon", "cuisine", "lucas", "bureau"].map((id, sort) => ({ id, name: id[0]!.toUpperCase() + id.slice(1), floor: null, sort }));

function deps(store: Store, devices: Device[], extra: Partial<HealthDeps> = {}): HealthDeps {
  return {
    store,
    devices: () => devices,
    rooms: () => rooms,
    now: () => NOW,
    version: "0.1.0",
    sha: "5a282a7abcdef",
    startedAt: NOW - 3 * 24 * H,
    zwaveMode: "direct",
    zwaveConnected: () => true,
    weatherEnabled: true,
    hasPosition: () => true,
    lastBackup: () => ({ at: NOW - 2 * 24 * H, where: "/opt/neohome/backups/neohome-x.tgz" }),
    disk: () => ({ free: 20e9, total: 64e9, path: "/app/data" }),
    dbBytes: () => 48e6,
    pushCount: () => 1,
    ...extra,
  };
}

function healthyStore() {
  const store = new Store(":memory:");
  store.setSetting("linky.config", { prm: "12345678901234", token: "x" });
  store.setSetting("linky.status", { lastOk: NOW - 4 * H, lastAttempt: NOW - 4 * H, lastError: null });
  store.setExtra("forecast", { fetchedAt: NOW - 20 * 60e3 }, NOW - 20 * 60e3);
  return store;
}

describe("santé de l'installation", () => {
  it("tout va bien : aucun point à regarder", () => {
    const store = healthyStore();
    const d = dev("salon", 5);
    store.upsertReading(d.id, "temperature", 19.5, NOW - 10 * 60e3, "zwave");
    store.upsertReading(d.id, "battery", 80, NOW - 10 * 60e3, "zwave");
    const r = healthReport(deps(store, [d]));
    expect(r.summary).toBe("Tout va bien");
    expect(r.level).toBe("ok");
    expect(r.issues).toBe(0);
    expect(r.batteries).toEqual([]);
    expect(r.items.find((i) => i.id === "version")!.title).toBe("NeoHome 0.1.0 (5a282a7)");
    expect(r.items.find((i) => i.id === "db")!.title).toBe("Base de données : 48 Mo");
  });

  it("piles faibles : une ligne par appareil, avec l'action, et la liste du prochain passage triée", () => {
    const store = healthyStore();
    const salon = dev("salon", 5);
    const cuisine = dev("cuisine", 6);
    const lucas = dev("lucas", 7, "Fibaro Heat Controller");
    const bureau = dev("bureau", 8);
    for (const d of [salon, cuisine, lucas, bureau]) store.upsertReading(d.id, "temperature", 19, NOW - 5 * 60e3, "zwave");
    store.upsertReading(salon.id, "battery", 15, NOW - 5 * 60e3, "zwave");
    store.upsertReading(cuisine.id, "battery", 6, NOW - 5 * 60e3, "zwave");
    store.upsertReading(lucas.id, "battery", 12, NOW - 5 * 60e3, "zwave");
    store.upsertReading(lucas.id, "sensorBattery", 18, NOW - 5 * 60e3, "zwave");
    store.upsertReading(bureau.id, "battery", 25, NOW - 5 * 60e3, "zwave"); // à prévoir, pas encore une alerte

    const r = healthReport(deps(store, [salon, cuisine, lucas, bureau]));
    expect(r.batteries.map((b) => [b.deviceId, b.what, b.value, b.urgent])).toEqual([
      ["cuisine", "Batterie", 6, true],
      ["lucas", "Batterie", 12, true],
      ["salon", "Batterie", 15, true],
      ["lucas", "Pile du capteur", 18, true],
      ["bureau", "Batterie", 25, false],
    ]);
    const batt = r.items.filter((i) => i.id.startsWith("battery:"));
    expect(batt).toHaveLength(4);
    expect(r.items.find((i) => i.id === "battery:cuisine:battery")).toMatchObject({ level: "alert", title: "Batterie faible : Vanne cuisine (6 %)", action: "Change les piles au prochain passage." });
    expect(r.items.find((i) => i.id === "battery:lucas:battery")!.action).toMatch(/Recharge la tête/);
    expect(r.items.find((i) => i.id === "battery:lucas:sensorBattery")!.action).toMatch(/pile du capteur/);
    expect(r.summary).toBe("4 points à regarder");
    expect(r.level).toBe("alert");
    // Le plus urgent en haut.
    expect(r.items[0]!.level).toBe("alert");
  });

  it("appareil muet depuis plus de 2 h, nœud mort, et le statut du nœud ne compte pas comme un signe de vie", () => {
    const store = healthyStore();
    const salon = dev("salon", 5, "Fibaro Heat Controller");
    const cuisine = dev("cuisine", 6);
    const lucas = dev("lucas", 7);
    store.upsertReading(salon.id, "temperature", 19, NOW - 3 * H, "zwave");
    store.upsertReading(salon.id, "nodeStatus", "Alive", NOW - 60e3, "zwave"); // réécrit régulièrement
    store.upsertReading(cuisine.id, "temperature", 19, NOW - 30 * H, "zwave");
    store.upsertReading(lucas.id, "temperature", 19, NOW - 40 * H, "zwave");
    store.upsertNodeStatus(7, "Dead", NOW - 40 * H);
    store.upsertNodeStatus(42, "dead", NOW - 100 * H); // nœud orphelin

    const r = healthReport(deps(store, [salon, cuisine, lucas]));
    expect(r.items.find((i) => i.id === "silent:salon")).toMatchObject({ level: "warn", title: "Vanne salon est silencieux depuis 3 h", href: "#/reseau" });
    expect(r.items.find((i) => i.id === "silent:salon")!.action).toMatch(/nœud 5/);
    expect(r.items.find((i) => i.id === "silent:cuisine")).toMatchObject({ level: "alert" });
    expect(r.items.find((i) => i.id === "dead:lucas")).toMatchObject({ level: "alert", title: "Vanne lucas ne répond plus" });
    expect(r.items.find((i) => i.id === "silent:lucas")).toBeUndefined();
    expect(r.items.find((i) => i.id === "dead-node:42")).toMatchObject({ level: "warn" });
  });

  it("liaisons et système : sauvegarde inconnue, disque presque plein, Linky, météo, Z-Wave", () => {
    const store = new Store(":memory:");
    store.setExtra("forecast", { fetchedAt: NOW - 5 * H }, NOW - 5 * H);
    const r = healthReport(
      deps(store, [], {
        lastBackup: () => null,
        disk: () => ({ free: 200e6, total: 32e9, path: "/app/data" }),
        zwaveConnected: () => false,
        pushCount: () => 0,
      }),
    );
    const by = Object.fromEntries(r.items.map((i) => [i.id, i]));
    expect(by.backup).toMatchObject({ level: "info", title: "Dernière sauvegarde : inconnue" });
    expect(by.disk).toMatchObject({ level: "alert", title: "Espace libre : 200 Mo sur 32 Go" });
    expect(by.linky).toMatchObject({ level: "info", title: "Compteur Linky non relié", href: "#/electricite" });
    expect(by.weather).toMatchObject({ level: "warn", title: "Météo : pas de mise à jour depuis 5 h" });
    expect(by.zwave).toMatchObject({ level: "alert" });
    expect(by.alerts).toMatchObject({ level: "info", href: "#/reglages" });
    expect(r.summary).toBe("3 points à regarder");
  });

  it("Linky en panne depuis plus de 2 jours", () => {
    const store = healthyStore();
    store.setSetting("linky.status", { lastOk: NOW - 72 * H, lastAttempt: NOW - H, lastError: "jeton refusé" });
    const r = healthReport(deps(store, []));
    expect(r.items.find((i) => i.id === "linky")).toMatchObject({ level: "warn", detail: "Dernière erreur : jeton refusé" });
  });

  it("retrouve la dernière sauvegarde : repère de update.sh ou archive la plus récente", () => {
    const root = mkdtempSync(join(tmpdir(), "neohome-health-"));
    const data = join(root, "data");
    const backups = join(root, "backups");
    mkdirSync(data);
    mkdirSync(backups);
    expect(findLastBackup(data, backupDirsFor(join(data, "neohome.db")))).toBeNull();

    const old = join(backups, "neohome-20261020-0400.tgz");
    writeFileSync(old, "x");
    utimesSync(old, new Date(NOW - 8 * 24 * H), new Date(NOW - 8 * 24 * H));
    expect(findLastBackup(data, backupDirsFor(join(data, "neohome.db")))).toEqual({ at: NOW - 8 * 24 * H, where: old });

    writeFileSync(join(data, "last-backup.json"), JSON.stringify({ at: NOW - H, file: "/opt/neohome/backups/neohome-20261028-1100.tgz" }));
    expect(findLastBackup(data, [backups])).toEqual({ at: NOW - H, where: "/opt/neohome/backups/neohome-20261028-1100.tgz" });
  });
});
