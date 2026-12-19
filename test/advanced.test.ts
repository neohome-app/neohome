import { describe, expect, it } from "vitest";
import type { Device } from "../src/devices.js";
import { advancedText, advancedView, plain } from "../src/http/advanced.js";

const T = Date.UTC(2026, 11, 15, 16, 30);
const dev = (over: Partial<Device>): Device => ({ id: "sonde", name: "Sonde de température", kind: "sensor", room: "cuisine", integration: "zigbee", externalId: "0x00124b0029aa55ee", nodeId: null, critical: false, ...over }) as Device;
const section = (v: ReturnType<typeof advancedView>, id: string) => v.sections.find((s) => s.id === id);
const value = (v: ReturnType<typeof advancedView>, id: string, label: string) => section(v, id)?.rows.find((r) => r.label === label)?.value;

describe("page « Avancé » d'un appareil", () => {
  it("sonde Zigbee : identité, liaison, réseau, intervalle de compte rendu et toutes les valeurs", () => {
    const v = advancedView(
      {
        device: dev({}),
        roomName: "Cuisine, Rez-de-chaussée",
        readings: [
          { key: "temperature", value: 20.7, time: T - 17 * 60e3, source: "zigbee" },
          { key: "humidity", value: 54.7, time: T - 9 * 60e3, source: "zigbee" },
          { key: "battery", value: 100, time: T - 17 * 60e3, source: "zigbee" },
          { key: "linkquality", value: 152, time: T - 17 * 60e3, source: "zigbee" },
        ],
        zigbee: {
          device: { ieee: "0x00124b0029aa55ee", name: "0x00124b0029aa55ee", type: "EndDevice", model: "SNZB-02D", vendor: "SONOFF", description: "Temperature and humidity sensor with screen", supported: true, interviewing: false, interviewCompleted: true, powerSource: "Battery", battery: 100, linkquality: 152, lastSeen: T - 9 * 60e3, available: null, kind: "sensor", readings: [], owner: { id: "sonde", name: "Sonde de température" }, reportMaxS: 1800, isNew: false, network: "garage" },
          network: { id: "garage", label: "garage", permitJoin: { active: false, endsAt: null }, connected: true, bridgeOnline: true, version: "2.14.4", coordinator: { type: "ConBee2/RaspBee2", ieee: null }, devices: 4 },
          elsewhere: ["principal"],
        },
      },
      T,
    );
    expect(v.sections.map((s) => s.id)).toEqual(["identity", "link", "zigbee", "values"]);
    expect(value(v, "identity", "Pièce")).toBe("Cuisine, Rez-de-chaussée");
    expect(value(v, "identity", "Protocole")).toBe("Zigbee");
    // Le dernier message est le plus récent de toutes les valeurs, avec son heure pour que l'appli dise « il y a 9 min ».
    expect(section(v, "link")!.rows[0]).toMatchObject({ label: "Dernier message", time: T - 9 * 60e3 });
    expect(value(v, "link", "Qualité du signal (LQI, 0 à 255)")).toBe("152");
    expect(value(v, "zigbee", "Réseau")).toBe("garage");
    expect(value(v, "zigbee", "Rôle")).toBe("Appareil terminal (ne relaie pas)");
    expect(value(v, "zigbee", "Alimentation")).toBe("Pile");
    expect(value(v, "zigbee", "Compte rendu de température")).toBe("au moins toutes les 30 min");
    expect(value(v, "zigbee", "Clé du réseau")).toBe("ConBee2/RaspBee2");
    expect(value(v, "zigbee", "Ancienne fiche à supprimer sur le réseau")).toBe("principal");
    // « Joignable » n'est pas connu : la ligne n'apparaît pas, plutôt qu'un tiret.
    expect(section(v, "zigbee")!.rows.map((r) => r.label)).not.toContain("Joignable (d'après Zigbee2MQTT)");
    expect(section(v, "values")!.rows.map((r) => r.label)).toEqual(["battery", "humidity", "linkquality", "temperature"]);
  });

  it("appareil Zigbee que Zigbee2MQTT ne connaît plus : c'est dit, au lieu d'un bloc vide", () => {
    const v = advancedView({ device: dev({}), roomName: null, readings: [], zigbee: null }, T);
    expect(section(v, "zigbee")!.note).toMatch(/a peut-être quitté le réseau/);
    expect(value(v, "link", "Dernier message")).toBe("jamais");
  });

  it("volet HomeKit : chaque caractéristique avec ses droits, et l'absence de « stop » se voit", () => {
    const v = advancedView(
      {
        device: dev({ id: "volet-roulant-2", name: "Volet roulant", kind: "cover", integration: "wifi", externalId: "hk-70ee50-52" }),
        roomName: "Salle de bains, Rez-de-chaussée",
        readings: [{ key: "position", value: 0, time: T, source: "homekit" }, { key: "nodeStatus", value: "Alive", time: T, source: "homekit" }],
        controls: { cover: { position: true, stop: true }, power: false },
        wifi: { id: "hk-70ee50-52", type: "homekit", host: "192.168.0.10", port: 5001, name: null, model: "Rolling shutter", gen: null, fw: "33", mac: null, kind: "cover", homekit: { bridge: "70:EE:50:C6:BC:A5", aid: 52, profile: { kind: "cover", cover: { position: 11, target: 10 } } }, addedAt: T - 86400e3 } as never,
        homekit: {
          accessory: {
            aid: 52,
            services: [
              { iid: 8, type: "8C", label: "volet", characteristics: [
                { iid: 10, type: "7C", label: "position visée", perms: ["pr", "pw", "ev"], format: "uint8", value: 0, min: 0, max: 100, step: 1 },
                { iid: 11, type: "6D", label: "position actuelle", perms: ["pr", "ev"], format: "uint8", value: 0, min: 0, max: 100, step: 1 },
              ] },
              { iid: 20, type: "EA22EA53-6227-55EA-AC24-73ACF3EEA0E8", label: "?", characteristics: [{ iid: 21, type: "4D05AE82", label: "?", perms: ["pw"], format: "bool" }] },
            ],
          },
        },
      },
      T,
    );
    const hk = section(v, "homekit")!;
    expect(hk.rows[0]).toMatchObject({ label: "volet · position visée", value: "0", detail: "pr pw ev · uint8 · 0 à 100 · pas 1" });
    expect(hk.rows[2]).toMatchObject({ label: "service EA22EA53-6227-55EA-AC24-73ACF3EEA0E8 · caractéristique 4D05AE82", value: "(écriture seule)" });
    expect(hk.rows.map((r) => r.label).join()).not.toMatch(/maintien/);
    expect(value(v, "link", "État annoncé")).toBe("Alive");
    // nodeStatus n'est pas une mesure : il n'est ni dans « toutes les valeurs », ni dans le dernier message.
    expect(section(v, "values")!.rows.map((r) => r.label)).toEqual(["position"]);
    expect(section(v, "controls")!.rows).toEqual([{ label: "cover", value: '{"position":true,"stop":true}', mono: true }]);
    expect(value(v, "wifi", "Pont HomeKit")).toBe("70:EE:50:C6:BC:A5");
  });

  it("pont HomeKit muet : la raison est donnée", () => {
    const v = advancedView({ device: dev({ integration: "wifi" }), roomName: null, readings: [], homekit: { error: "pont injoignable" } }, T);
    expect(section(v, "homekit")!.note).toBe("Le pont n'a pas répondu : pont injoignable.");
  });

  it("jamais de secret : ni mot de passe, ni clé locale Tuya", () => {
    const v = advancedView(
      {
        device: dev({ id: "prise", kind: "plug", integration: "wifi", externalId: "tuya-1" }),
        roomName: "Salon",
        readings: [],
        wifi: { id: "tuya-1", type: "tuya", host: "192.168.0.33", port: 6668, name: "Prise", model: "LSC", gen: null, fw: "1.2", mac: "AA:BB:CC:DD:EE:FF", username: "admin", password: "tulipe-secrete", kind: "plug", tuya: { devId: "bf1234567890", key: "CLE-LOCALE-SECRETE", version: "3.4", profile: {} }, addedAt: T } as never,
      },
      T,
    );
    const all = JSON.stringify(v) + advancedText(v, "0.1.0");
    expect(all).not.toMatch(/tulipe-secrete|CLE-LOCALE-SECRETE|admin/);
    expect(value(v, "wifi", "Identifiant Tuya")).toBe("bf1234567890");
    expect(value(v, "wifi", "Adresse")).toBe("192.168.0.33:6668");
  });

  it("Z-Wave : numéro de nœud et valeurs brutes, classe par classe", () => {
    const v = advancedView(
      {
        device: dev({ id: "trv", kind: "trv", integration: "zwave", externalId: "12", nodeId: 12 }),
        roomName: "Salon",
        readings: [],
        zwave: [
          { nodeId: 12, commandClass: 67, endpoint: 0, property: "setpoint", propertyKey: "1", value: 19, time: T },
          { nodeId: 12, commandClass: 128, endpoint: 1, property: "level", propertyKey: "", value: 80, time: T },
        ],
      },
      T,
    );
    expect(value(v, "zwave", "Numéro de nœud")).toBe("12");
    expect(section(v, "zwave-values")).toMatchObject({ raw: true });
    expect(section(v, "zwave-values")!.rows.map((r) => `${r.label} = ${r.value}${r.detail ? ` (${r.detail})` : ""}`)).toEqual(["67 · setpoint · 1 = 19", "128 · level = 80 (sortie 1)"]);
  });

  it("« Copier pour le support » : la fiche en texte, avec la version et l'heure de chaque valeur", () => {
    const v = advancedView({ device: dev({}), roomName: "Cuisine", readings: [{ key: "temperature", value: 20.7, time: T, source: "zigbee" }], zigbee: null }, T);
    const text = advancedText(v, "0.1.0+f1133ed");
    expect(text.split("\n")[0]).toBe("NeoHome 0.1.0+f1133ed — Sonde de température (sonde)");
    expect(text).toContain("## Toutes les valeurs reçues\ntemperature : 20.7 (zigbee) [2026-12-15T16:30:00.000Z]");
    expect(text).toContain("## Zigbee\nZigbee2MQTT ne connaît pas");
  });

  it("valeurs lisibles telles quelles", () => {
    expect([plain(true), plain(false), plain(null), plain(""), plain(0), plain({ a: 1 })]).toEqual(["oui", "non", "—", "—", "0", '{"a":1}']);
    expect(plain({ long: "x".repeat(500) }).length).toBe(401);
  });
});
