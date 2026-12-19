import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Auth } from "../src/auth.js";
import { CommandService } from "../src/commands/service.js";
import { parseRegistry } from "../src/devices.js";
import { entityViews } from "../src/entities/view.js";
import { openHome } from "../src/home.js";
import { registerApi, type AppContext } from "../src/http/api.js";
import { buildServer } from "../src/http/server.js";
import { Ingest } from "../src/ingest.js";
import { integrationCatalog } from "../src/integrations/catalog.js";
import { Store } from "../src/store/db.js";
import { SENSOR_REPORTING, ZigbeeBridge, coverBody, reportingNeeds } from "../src/zigbee/bridge.js";
import { actionSetFromControls, buttonActionsFromExposes, controlsFromExposes, lightBody, readingKeysFromExposes, stateToReadings, suggestKind } from "../src/zigbee/exposes.js";
import { zigbeeTopicAllowed } from "../src/zigbee/mqtt.js";
import { ZigbeeNetworks, parseExtraNetworks } from "../src/zigbee/networks.js";
import { parseZlinky, tariffPeriodLabel, zlinkyInfoFromExposes } from "../src/zigbee/zlinky.js";
import { BRIDGE_DEVICES, FakeTransport, IEEE, ZLINKY_HISTO_TRI_HCHP, ZLINKY_STANDARD_TRI } from "./fixtures/z2m.js";

const dev = (ieee: string) => BRIDGE_DEVICES.find((d) => d.ieee_address === ieee)!;

describe("Zigbee : exposes → lectures NeoHome", () => {
  it("traduit un capteur, une ouverture, une prise et une tête thermostatique", () => {
    expect(stateToReadings({ temperature: 12.4, humidity: 81, pressure: 1003, battery: 97, linkquality: 72, voltage: 3005 }, dev(IEEE.aqara).definition!.exposes)).toEqual({
      temperature: 12.4,
      humidity: 81,
      pressure: 1003,
      battery: 97,
      linkquality: 72,
    });
    // contact = true veut dire FERMÉ chez Zigbee2MQTT.
    expect(stateToReadings({ contact: true, battery: 100 }, dev(IEEE.door).definition!.exposes)).toEqual({ open: false, battery: 100 });
    expect(stateToReadings({ contact: false }).open).toBe(true);
    expect(stateToReadings({ state: "ON", power: 1850.3, energy: 12.7 }, dev(IEEE.plug).definition!.exposes)).toEqual({ on: true, powerW: 1850.3, energyKWh: 12.7 });
    expect(stateToReadings({ state: "OFF" }).on).toBe(false);
    expect(stateToReadings({ local_temperature: 18.5, occupied_heating_setpoint: 19, current_heating_setpoint: 7, pi_heating_demand: 40 })).toEqual({ temperature: 18.5, setpoint: 19, valvePosition: 40 });
    expect(stateToReadings({ occupancy: true, water_leak: false, illuminance: 3, illuminance_lux: 120, battery_low: true })).toEqual({ occupancy: true, leak: false, illuminance: 120, batteryLow: true });
  });

  it("devine le type d'appareil et ce qu'il fournira", () => {
    expect(suggestKind(dev(IEEE.zlinky))).toBe("meter");
    expect(suggestKind(dev(IEEE.aqara))).toBe("sensor");
    expect(suggestKind(dev(IEEE.door))).toBe("contact");
    expect(suggestKind(dev(IEEE.plug))).toBe("plug");
    expect(suggestKind(dev(IEEE.trv))).toBe("trv");
    expect(suggestKind({ type: "Router", definition: null })).toBe("repeater");
    expect(readingKeysFromExposes(dev(IEEE.plug).definition!.exposes)).toEqual(["on", "powerW", "energyKWh"]);
    expect(readingKeysFromExposes(dev(IEEE.trv).definition!.exposes).sort()).toEqual(["battery", "setpoint", "temperature"]);
  });

  it("lit les commandes possibles dans les exposes", () => {
    expect(actionSetFromControls(controlsFromExposes(dev(IEEE.plug).definition!.exposes))).toEqual({ power: true });
    expect(actionSetFromControls(controlsFromExposes(dev(IEEE.trv).definition!.exposes))).toEqual({ setpoint: { min: 4, max: 35, step: 0.5 }, modes: ["off", "heat"] });
    expect(actionSetFromControls(controlsFromExposes(dev(IEEE.aqara).definition!.exposes))).toEqual({});
  });
});

describe("ZLinky (LiXee) sur Linky triphasé", () => {
  it("mode standard : puissance par phase, intensités, index EASF, période et Tempo de demain", () => {
    const info = zlinkyInfoFromExposes(ZLINKY_STANDARD_TRI);
    expect(info).toMatchObject({ mode: "standard", threePhase: true });
    expect(info.tierNames[1]).toBe("EASF01");
    const r = parseZlinky(
      {
        current_summ_delivered: 45678.12,
        current_tier1_summ_delivered: 30000.5,
        current_tier2_summ_delivered: 10000.25,
        current_tier3_summ_delivered: 0,
        rms_current: 3,
        rms_current_ph_b: 5,
        rms_current_ph_c: 1,
        apparent_power: 690,
        apparent_power_ph_b: 1150,
        apparent_power_ph_c: 230,
        total_apparent_power: 2070,
        current_price: "HC  BLEU",
        current_tarif: "TEMPO",
        status_register_breakout: { tempo_demain: "ROUGE" },
        site_id: "12345678901234",
        linkquality: 120,
      },
      info,
    );
    expect(r).toEqual({
      ticMode: "standard",
      apparentPowerVA: 2070,
      apparentPowerVA1: 690,
      apparentPowerVA2: 1150,
      apparentPowerVA3: 230,
      currentA1: 3,
      currentA2: 5,
      currentA3: 1,
      energyKWh: 45678.12,
      index_EASF01: 30000.5,
      index_EASF02: 10000.25,
      tariffCode: "HC  BLEU",
      tariffPeriod: "Heures creuses, jour bleu",
      tomorrowColor: "rouge",
      linkquality: 120,
    });
    // Le numéro PRM n'est pas recopié dans les lectures.
    expect(Object.values(r)).not.toContain("12345678901234");
  });

  it("mode standard sans total publié : somme des trois phases", () => {
    const r = parseZlinky({ apparent_power: 100, apparent_power_ph_b: 200, apparent_power_ph_c: 300 }, zlinkyInfoFromExposes(ZLINKY_STANDARD_TRI));
    expect(r.apparentPowerVA).toBe(600);
  });

  it("mode historique (HC/HP) : PAPP, IINST1-3, index HCHC/HCHP, PTEC", () => {
    const info = zlinkyInfoFromExposes(ZLINKY_HISTO_TRI_HCHP);
    expect(info).toMatchObject({ mode: "historique", threePhase: true, tierNames: { 1: "HCHC", 2: "HCHP" } });
    const r = parseZlinky(
      {
        current_summ_delivered: 0,
        current_tier1_summ_delivered: 12345.67,
        current_tier2_summ_delivered: 23456.78,
        rms_current: 4,
        rms_current_ph_b: 2,
        rms_current_ph_c: 7,
        apparent_power: 3010,
        active_register_tier_delivered: "HP..",
        current_price: "HP..",
        current_tarif: "HC..",
        presence_potential: 0,
        linkquality: 90,
      },
      info,
    );
    expect(r).toEqual({
      ticMode: "historique",
      apparentPowerVA: 3010,
      currentA1: 4,
      currentA2: 2,
      currentA3: 7,
      index_HCHC: 12345.67,
      index_HCHP: 23456.78,
      energyKWh: 35802.45,
      tariffCode: "HP..",
      tariffPeriod: "Heures pleines",
      linkquality: 90,
    });
  });

  it("mode historique Tempo, sans exposes : devine depuis le message (DEMAIN, BBR)", () => {
    const r = parseZlinky({
      current_tarif: "BBR(",
      current_tier1_summ_delivered: 100,
      current_tier2_summ_delivered: 200,
      current_tier5_summ_delivered: 5,
      tomorrow_color: "ROUG",
      active_register_tier_delivered: "HCJB",
      apparent_power: 1500,
      rms_current: 7,
    });
    expect(r).toMatchObject({
      ticMode: "historique",
      apparentPowerVA: 1500,
      currentA: 7,
      index_BBRHCJB: 100,
      index_BBRHPJB: 200,
      index_BBRHCJR: 5,
      energyKWh: 305,
      tariffPeriod: "Heures creuses, jour bleu",
      tomorrowColor: "rouge",
    });
    expect(parseZlinky({ tomorrow_color: "----" }).tomorrowColor).toBeUndefined();
  });

  it("rend les périodes tarifaires lisibles", () => {
    expect(tariffPeriodLabel("TH..")).toBe("Base");
    expect(tariffPeriodLabel("HC..")).toBe("Heures creuses");
    expect(tariffPeriodLabel("HPJR")).toBe("Heures pleines, jour rouge");
    expect(tariffPeriodLabel("HEURE  PLEINE")).toBe("Heures pleines");
    expect(tariffPeriodLabel("PM..")).toBe("Pointe mobile");
    expect(tariffPeriodLabel("SUPER CREUSE")).toBe("Heures super creuses");
    expect(tariffPeriodLabel("WEEK-END")).toBe("Week-end");
  });
});

function bridgeSetup(opts: { repeatMs?: number } = {}) {
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  const transport = new FakeTransport();
  let t = 1_000_000;
  const bridge = new ZigbeeBridge(transport, { devices: () => home.devices, ingest, store, now: () => t, repeatMs: opts.repeatMs });
  return { store, home, ingest, transport, bridge, tick: (ms: number) => (t += ms), now: () => t };
}

describe("Sondes sur pile : un compte rendu au moins toutes les 30 minutes", () => {
  const SNZB = "0xb0e8e8fffeea8925";
  const sonde = (reportings?: Array<{ cluster: string; max: number }>) => ({
    ieee_address: SNZB,
    friendly_name: "Sonde Hugo",
    type: "EndDevice",
    power_source: "Battery",
    definition: { model: "SNZB-02D", vendor: "SONOFF", exposes: [{ type: "numeric", name: "temperature", property: "temperature", access: 1 }, { type: "numeric", name: "humidity", property: "humidity", access: 1 }] },
    endpoints: {
      "1": {
        clusters: { input: ["genBasic", "genPowerCfg", "msTemperatureMeasurement", "msRelativeHumidity"], output: ["genOta"] },
        configured_reportings: (reportings ?? []).map((r) => ({ cluster: r.cluster, attribute: "measuredValue", minimum_report_interval: 10, maximum_report_interval: r.max, reportable_change: 100 })),
      },
    },
  });

  it("repère ce qu'il faut régler : jamais réglé, ou une heure au lieu de 30 minutes", () => {
    expect(reportingNeeds(sonde()).map((n) => n.cluster)).toEqual(["msTemperatureMeasurement", "msRelativeHumidity"]);
    expect(reportingNeeds(sonde([{ cluster: "msTemperatureMeasurement", max: 3600 }, { cluster: "msRelativeHumidity", max: 1800 }])).map((n) => n.cluster)).toEqual(["msTemperatureMeasurement"]);
    expect(reportingNeeds(sonde([{ cluster: "msTemperatureMeasurement", max: 1800 }, { cluster: "msRelativeHumidity", max: 900 }]))).toEqual([]);
    // Pas une sonde sur pile : on ne touche à rien (prise, relais, routeur).
    expect(reportingNeeds({ ...sonde(), type: "Router" })).toEqual([]);
    expect(reportingNeeds(dev(IEEE.zlinky))).toEqual([]);
  });

  it("règle la sonde au moment où elle parle, une fois, puis plus rien quand c'est accepté", () => {
    const { transport, bridge, home, tick } = bridgeSetup();
    transport.boot("zigbee2mqtt", [...BRIDGE_DEVICES, sonde([{ cluster: "msTemperatureMeasurement", max: 3600 }])] as never);
    home.repo.add({ name: "Sonde de température", kind: "sensor", room: "salon", integration: "zigbee", externalId: SNZB });
    const asks = () => transport.sent.filter((m) => m.topic === "zigbee2mqtt/bridge/request/device/configure_reporting");
    // Message gardé par le serveur MQTT : la sonde ne parle pas vraiment, elle dort.
    bridge.handle("zigbee2mqtt/Sonde Hugo", JSON.stringify({ temperature: 18.4 }), true);
    expect(asks()).toHaveLength(0);
    // Elle parle : demande pour la température et l'humidité, 30 minutes au plus.
    transport.emit("zigbee2mqtt/Sonde Hugo", { temperature: 18.5, humidity: 50 });
    expect(asks().map((m) => m.payload)).toEqual([
      expect.objectContaining({ id: SNZB, endpoint: 1, cluster: "msTemperatureMeasurement", attribute: "measuredValue", minimum_report_interval: 60, maximum_report_interval: 1800, reportable_change: 20 }),
      expect.objectContaining({ id: SNZB, endpoint: 1, cluster: "msRelativeHumidity", maximum_report_interval: 1800, reportable_change: 200 }),
    ]);
    // Pas de rafale : rien de plus au message suivant.
    transport.emit("zigbee2mqtt/Sonde Hugo", { temperature: 18.6 });
    expect(asks()).toHaveLength(2);
    // La température est acceptée, l'humidité refusée (sonde rendormie) : seule l'humidité est redemandée plus tard.
    transport.emit("zigbee2mqtt/bridge/response/device/configure_reporting", { status: "ok", data: { id: SNZB, endpoint: 1, cluster: "msTemperatureMeasurement" } });
    transport.emit("zigbee2mqtt/bridge/response/device/configure_reporting", { status: "error", error: "Timeout", data: { id: SNZB, endpoint: 1, cluster: "msRelativeHumidity" } });
    expect(bridge.state().events.some((e) => /refusé/.test(e.msg))).toBe(false);
    tick(SENSOR_REPORTING.retryMs);
    transport.emit("zigbee2mqtt/Sonde Hugo", { humidity: 51 });
    expect(asks().slice(2).map((m) => m.payload.cluster)).toEqual(["msRelativeHumidity"]);
    // Zigbee2MQTT republie la liste avec le réglage fait : plus aucune demande, et l'intervalle est affiché.
    transport.emit("zigbee2mqtt/bridge/devices", [...BRIDGE_DEVICES, sonde([{ cluster: "msTemperatureMeasurement", max: 1800 }, { cluster: "msRelativeHumidity", max: 1800 }])]);
    tick(SENSOR_REPORTING.retryMs);
    transport.emit("zigbee2mqtt/Sonde Hugo", { temperature: 18.7 });
    expect(asks()).toHaveLength(3);
    expect(bridge.state().devices.find((d) => d.ieee === SNZB)?.reportMaxS).toBe(1800);
  });

  it("une sonde pas encore rangée dans la maison n'est pas réglée", () => {
    const { transport } = bridgeSetup();
    transport.boot("zigbee2mqtt", [...BRIDGE_DEVICES, sonde()] as never);
    transport.emit("zigbee2mqtt/Sonde Hugo", { temperature: 18.5 });
    expect(transport.sent.filter((m) => m.topic.endsWith("configure_reporting"))).toHaveLength(0);
  });
});

describe("Pont Zigbee2MQTT", () => {
  it("suit l'état du pont et la liste des appareils (sans le coordinateur)", () => {
    const { transport, bridge } = bridgeSetup();
    expect(bridge.state()).toMatchObject({ connected: true, bridgeOnline: false, devices: [] });
    transport.boot();
    const s = bridge.state();
    expect(s).toMatchObject({ bridgeOnline: true, version: "2.6.0", coordinator: { type: "EmberZNet" }, permitJoin: { active: false } });
    expect(s.devices.map((d) => d.ieee)).not.toContain(IEEE.coordinator);
    expect(s.devices.find((d) => d.ieee === IEEE.zlinky)).toMatchObject({ name: "Linky", kind: "meter", vendor: "LiXee", owner: null });
    // Ancien format (Zigbee2MQTT 1.x) : texte brut.
    transport.emit("zigbee2mqtt/bridge/state", "offline");
    expect(bridge.bridgeOnline).toBe(false);
  });

  it("remonte les appuis d'un bouton sans fil, sauf ceux gardés en mémoire par le serveur MQTT", () => {
    const { transport, bridge, home } = bridgeSetup();
    transport.boot();
    const d = home.repo.add({ name: "Bouton garage", kind: "other", room: "salon", integration: "zigbee", externalId: IEEE.zlinky });
    const seen: string[] = [];
    bridge.on("action", (e) => seen.push(`${e.deviceId}:${e.action}`));
    transport.emit("zigbee2mqtt/Linky", { action: "single" });
    transport.emit("zigbee2mqtt/Linky", { action: "single" });
    transport.emit("zigbee2mqtt/Linky", { action: "" });
    transport.emit("zigbee2mqtt/Linky", { battery: 90 });
    bridge.handle("zigbee2mqtt/Linky", JSON.stringify({ action: "double" }), true);
    expect(seen).toEqual([`${d.id}:single`, `${d.id}:single`]);
    expect(buttonActionsFromExposes([{ type: "enum", name: "action", property: "action", access: 1, values: ["single", "double", "long"] }])).toEqual(["single", "double", "long"]);
    expect(buttonActionsFromExposes([{ type: "numeric", name: "battery", property: "battery", access: 1 }])).toEqual([]);
  });

  it("ouvre et ferme le réseau avec les bonnes demandes", () => {
    const { transport, bridge, tick } = bridgeSetup();
    transport.boot();
    bridge.permitJoin(120);
    expect(transport.sent[0]!.topic).toBe("zigbee2mqtt/bridge/request/permit_join");
    expect(transport.sent[0]!.payload).toMatchObject({ time: 120, value: true });
    expect(typeof transport.sent[0]!.payload.transaction).toBe("string");
    expect(bridge.state().permitJoin).toMatchObject({ active: true, endsAt: 1_000_000 + 120_000 });
    // Zigbee2MQTT confirme avec l'heure de fin.
    transport.emit("zigbee2mqtt/bridge/info", { version: "2.6.0", permit_join: true, permit_join_end: 1_000_000 + 119_000 });
    expect(bridge.state().permitJoin.endsAt).toBe(1_119_000);
    tick(120_000);
    expect(bridge.state().permitJoin.active).toBe(false);

    bridge.stopJoin();
    expect(transport.sent[1]).toEqual({ topic: "zigbee2mqtt/bridge/request/permit_join", payload: expect.objectContaining({ time: 0, value: false }) });
    expect(() => bridge.permitJoin(0)).toThrow(/Durée invalide/);
    expect(() => bridge.permitJoin(300)).toThrow(/Durée invalide/);
  });

  it("renomme et retire un appareil ; refuse quand le pont est muet", () => {
    const { transport, bridge } = bridgeSetup();
    transport.boot();
    bridge.rename(IEEE.aqara, "Capteur cellier");
    expect(transport.sent.at(-1)).toEqual({ topic: "zigbee2mqtt/bridge/request/device/rename", payload: expect.objectContaining({ from: IEEE.aqara, to: "Capteur cellier" }) });
    expect(() => bridge.rename(IEEE.aqara, "a/set")).toThrow(/Nom invalide/);
    bridge.remove(IEEE.door);
    expect(transport.sent.at(-1)).toEqual({ topic: "zigbee2mqtt/bridge/request/device/remove", payload: expect.objectContaining({ id: IEEE.door, force: false }) });
    expect(() => bridge.remove("0x0000000000000000")).toThrow(/inconnu/);
    expect(() => bridge.remove(IEEE.coordinator)).toThrow(/inconnu/);
    transport.connected = false;
    expect(() => bridge.permitJoin(60)).toThrow(/ne répond pas/);
  });

  it("note les appareils arrivés pendant l'appairage", () => {
    const { transport, bridge } = bridgeSetup();
    transport.boot();
    bridge.permitJoin(120);
    transport.emit("zigbee2mqtt/bridge/event", { type: "device_joined", data: { friendly_name: IEEE.trv, ieee_address: IEEE.trv } });
    transport.emit("zigbee2mqtt/bridge/event", { type: "device_interview", data: { friendly_name: IEEE.trv, ieee_address: IEEE.trv, status: "successful", supported: true, definition: { vendor: "SONOFF", model: "TRVZB" } } });
    const s = bridge.state();
    expect(s.devices[0]).toMatchObject({ ieee: IEEE.trv, isNew: true });
    expect(s.events.map((e) => e.msg).join(" | ")).toMatch(/Nouvel appareil.*SONOFF TRVZB est prêt/);
  });

  it("enregistre les lectures des appareils de la maison, sans doublons inutiles", () => {
    const { store, home, transport, bridge, tick } = bridgeSetup({ repeatMs: 600_000 });
    transport.boot();
    const linky = { current_summ_delivered: 45678.12, apparent_power: 690, apparent_power_ph_b: 1150, apparent_power_ph_c: 230, total_apparent_power: 2070, rms_current: 3, current_price: "HEURE PLEINE", linkquality: 120 };
    // Pas encore dans la maison : rien d'enregistré, mais l'état est gardé pour l'aperçu.
    transport.emit("zigbee2mqtt/Linky", linky);
    expect(bridge.state().devices.find((d) => d.ieee === IEEE.zlinky)).toMatchObject({ linkquality: 120, readings: expect.arrayContaining(["apparentPowerVA", "energyKWh", "tariffPeriod"]) });

    const d = home.repo.add({ name: "Compteur Linky", kind: "meter", room: "salon", integration: "zigbee", externalId: IEEE.zlinky.toUpperCase().replace("0X", "0x"), model: "LiXee ZLinky_TIC" });
    bridge.replay(IEEE.zlinky);
    const readings = new Map(store.readingsFor(d.id).map((r) => [r.key, r]));
    expect(readings.get("apparentPowerVA")).toMatchObject({ value: 2070, source: "zigbee" });
    expect(readings.get("apparentPowerVA2")?.value).toBe(1150);
    expect(readings.get("tariffPeriod")?.value).toBe("Heures pleines");

    // Même valeur une minute plus tard : pas de nouveau point ; nouvelle valeur : oui.
    tick(60_000);
    transport.emit("zigbee2mqtt/Linky", linky);
    transport.emit("zigbee2mqtt/Linky", { ...linky, total_apparent_power: 2500 });
    expect(store.historyPoints(d.id, "energyKWh", 0)).toHaveLength(1);
    expect(store.historyPoints(d.id, "apparentPowerVA", 0).map((p) => p[1])).toEqual([2070, 2500]);
    // Après le délai, la valeur inchangée est réenregistrée (courbe continue).
    tick(600_000);
    transport.emit("zigbee2mqtt/Linky", linky);
    expect(store.historyPoints(d.id, "energyKWh", 0)).toHaveLength(2);

    // Les libellés suivent (entités sans découverte Z-Wave).
    const ents = entityViews(d, store);
    expect(ents.find((e) => e.key === "apparentPowerVA")).toMatchObject({ label: "Puissance appelée", unit: "VA" });
    expect(ents.find((e) => e.key === "currentA1")).toMatchObject({ label: "Intensité phase 1", unit: "A" });

    // Disponibilité → statut du nœud.
    transport.emit("zigbee2mqtt/Linky/availability", { state: "offline" });
    expect(store.readingsFor(d.id).find((r) => r.key === "nodeStatus")?.value).toBe("Dead");
    // Nos propres ordres ne sont pas pris pour un état.
    transport.emit("zigbee2mqtt/Linky/set", { state: "ON" });
  });

  it("ignore l'état republié au redémarrage de Zigbee2MQTT (last_seen ancien)", () => {
    const { store, home, transport, now, tick } = bridgeSetup();
    transport.boot();
    const d = home.repo.add({ name: "Compteur Linky", kind: "meter", room: "salon", integration: "zigbee", externalId: IEEE.zlinky });
    tick(3_600_000);
    transport.emit("zigbee2mqtt/Linky", { total_apparent_power: 900, last_seen: new Date(now() - 8 * 3_600_000).toISOString() });
    expect(store.historyPoints(d.id, "apparentPowerVA", 0)).toHaveLength(0);
    transport.emit("zigbee2mqtt/Linky", { total_apparent_power: 950, last_seen: new Date(now()).toISOString() });
    expect(store.historyPoints(d.id, "apparentPowerVA", 0).map((p) => p[1])).toEqual([950]);
  });

  it("libellés des index historiques", () => {
    const { store, home, transport, bridge } = bridgeSetup();
    transport.boot("zigbee2mqtt", BRIDGE_DEVICES.map((x) => (x.ieee_address === IEEE.zlinky ? { ...x, definition: { ...x.definition!, exposes: ZLINKY_HISTO_TRI_HCHP } } : x)));
    const d = home.repo.add({ name: "Linky", kind: "meter", room: "salon", integration: "zigbee", externalId: IEEE.zlinky });
    transport.emit("zigbee2mqtt/Linky", { current_tier1_summ_delivered: 10, current_tier2_summ_delivered: 20, active_register_tier_delivered: "HC.." });
    void bridge;
    const ents = entityViews(d, store);
    expect(ents.find((e) => e.key === "index_HCHC")).toMatchObject({ label: "Index heures creuses", unit: "kWh", value: 10 });
    expect(ents.find((e) => e.key === "tariffPeriod")?.value).toBe("Heures creuses");
  });

  it("pilote prises et têtes par <base>/<appareil>/set, via le service de commandes", async () => {
    const { store, home, transport, bridge } = bridgeSetup();
    transport.boot("maison/z2m");
    expect(transport.sent).toHaveLength(0);
    const plug = home.repo.add({ name: "Sèche-linge", kind: "plug", room: "salon", integration: "zigbee", externalId: IEEE.plug });
    const trv = home.repo.add({ name: "Tête bureau", kind: "trv", room: "salon", integration: "zigbee", externalId: IEEE.trv });
    const commands = new CommandService(store, [bridge], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null, minIntervalMs: 0 });
    // Base différente : le pont ne doit pas voir les messages de « maison/z2m ».
    expect(bridge.state().devices).toHaveLength(0);

    const t2 = new FakeTransport();
    const b2 = new ZigbeeBridge(t2, { baseTopic: "maison/z2m/", devices: () => home.devices });
    t2.boot("maison/z2m");
    const c2 = new CommandService(store, [b2], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null, minIntervalMs: 0 });
    await c2.send(plug.id, { action: "power", value: false });
    expect(t2.sent.at(-1)).toEqual({ topic: "maison/z2m/Prise sèche-linge/set", payload: { state: "OFF" } });
    await c2.send(trv.id, { action: "setpoint", value: 19.3 });
    expect(t2.sent.at(-1)).toEqual({ topic: "maison/z2m/Tête bureau/set", payload: { occupied_heating_setpoint: 19.5 } });
    await c2.send(trv.id, { action: "mode", value: "off" });
    expect(t2.sent.at(-1)!.payload).toEqual({ system_mode: "off" });
    await expect(c2.send(trv.id, { action: "setpoint", value: 40 })).rejects.toThrow(/hors limites/);
    await expect(c2.send(plug.id, { action: "setpoint", value: 20 })).rejects.toThrow(/pas de consigne/);
    expect(commands.backendFor(plug)?.id).toBe("zigbee");
  });

  it("ne publie que vers Zigbee2MQTT", () => {
    expect(zigbeeTopicAllowed("zigbee2mqtt", "zigbee2mqtt/bridge/request/permit_join")).toBe(true);
    expect(zigbeeTopicAllowed("zigbee2mqtt", "zigbee2mqtt/Prise/set")).toBe(true);
    expect(zigbeeTopicAllowed("zigbee2mqtt", "zigbee2mqtt/bridge/state")).toBe(false);
    expect(zigbeeTopicAllowed("zigbee2mqtt", "zwave/_CLIENTS/ZWAVE_GATEWAY/api/startInclusion/set")).toBe(false);
  });
});

describe("Zigbee : catalogue et API", () => {
  it("état de l'intégration selon le pont", () => {
    const z = (connected: boolean, bridgeOnline: boolean) => integrationCatalog({ devices: [], zwaveMode: "zwave-js", weatherEnabled: false, zigbee: { connected, bridgeOnline } }).find((i) => i.id === "zigbee")!;
    expect(integrationCatalog({ devices: [], zwaveMode: "zwave-js", weatherEnabled: false }).find((i) => i.id === "zigbee")).toMatchObject({ status: "needs-hardware" });
    expect(z(true, true)).toMatchObject({ status: "active", addMethods: [{ id: "pairing", label: "Ouvrir le réseau Zigbee", available: true }] });
    expect(z(true, false)).toMatchObject({ status: "disabled", addMethods: [{ available: false }] });
    expect(z(false, false).status).toBe("disabled");
  });

  function apiSetup() {
    const s = bridgeSetup();
    const commands = new CommandService(s.store, [s.bridge], { enabled: true, getDevice: (id) => s.home.repo.get(id), listDevices: () => s.home.devices, getStatus: () => null });
    const ctx = {
      store: s.store,
      home: s.home,
      ingest: s.ingest,
      commands,
      auth: new Auth(s.store, "proxy"),
      bus: new EventEmitter(),
      zigbee: s.bridge,
      refresh: async () => ({ refreshed: [] }),
      site: () => ({ name: "Test" }),
      info: { version: "test", zwaveMode: "none", startedAt: 0 },
    } as unknown as AppContext;
    const app = buildServer({ registry: s.home, store: s.store, ingest: s.ingest, mqttConnected: () => true, writeEnabled: false, logLevel: "silent", repo: s.home.repo, commands, integrations: { zwaveMode: "zwave-js", weatherEnabled: false, zigbee: s.bridge }, extend: (a) => registerApi(a, ctx) });
    return { ...s, app };
  }
  const json = (body: unknown) => ({ payload: JSON.stringify(body), headers: { "content-type": "application/json" } });

  it("GET, appairage, arrêt, ajout à la maison, retrait", async () => {
    const { app, transport, store } = apiSetup();
    transport.boot();
    const st = (await app.inject("/api/zigbee")).json() as { bridgeOnline: boolean; devices: unknown[] };
    expect(st.bridgeOnline).toBe(true);
    expect(st.devices).toHaveLength(5);
    expect(((await app.inject("/api/integrations")).json() as Array<{ id: string; status: string }>).find((i) => i.id === "zigbee")?.status).toBe("active");

    const pj = await app.inject({ method: "POST", url: "/api/zigbee/permit-join", ...json({ seconds: 120 }) });
    expect(pj.statusCode).toBe(200);
    expect(pj.json()).toMatchObject({ permitJoin: { active: true } });
    expect(transport.sent.at(-1)!.payload).toMatchObject({ time: 120 });
    expect((await app.inject({ method: "POST", url: "/api/zigbee/permit-join", ...json({ seconds: 999 }) })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/zigbee/stop", ...json({}) })).json()).toMatchObject({ permitJoin: { active: false } });

    transport.emit("zigbee2mqtt/Linky", { total_apparent_power: 1800, apparent_power: 600, current_summ_delivered: 100 });
    const adopted = await app.inject({ method: "POST", url: `/api/zigbee/devices/${IEEE.zlinky}/adopt`, ...json({ name: "Compteur Linky", room: "salon" }) });
    expect(adopted.statusCode).toBe(201);
    expect(adopted.json()).toMatchObject({ kind: "meter", integration: "zigbee", externalId: IEEE.zlinky, model: "LiXee ZLinky_TIC", readings: { apparentPowerVA: 1800, energyKWh: 100 } });
    expect((await app.inject({ method: "POST", url: `/api/zigbee/devices/${IEEE.zlinky}/adopt`, ...json({ name: "Doublon", room: "salon" }) })).statusCode).toBe(409);
    expect(store.readingsFor("compteur-linky").length).toBeGreaterThan(0);

    expect((await app.inject({ method: "PATCH", url: `/api/zigbee/devices/${IEEE.aqara}`, ...json({ name: "Cave" }) })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/api/zigbee/devices/${IEEE.door}?force=1` })).statusCode).toBe(200);
    expect(transport.sent.at(-1)).toMatchObject({ topic: "zigbee2mqtt/bridge/request/device/remove", payload: { id: IEEE.door, force: true } });
    expect((await app.inject({ method: "DELETE", url: "/api/zigbee/devices/pas-une-adresse" })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: "/api/zigbee/devices/0x0000000000000001" })).statusCode).toBe(404);

    transport.connected = false;
    expect((await app.inject({ method: "POST", url: "/api/zigbee/permit-join", ...json({}) })).statusCode).toBe(503);
    await app.close();
  });

  it("répond proprement quand Zigbee n'est pas réglé", async () => {
    const s = bridgeSetup();
    const ctx = { store: s.store, home: s.home, ingest: s.ingest, auth: new Auth(s.store, "proxy"), bus: new EventEmitter(), info: { version: "t", zwaveMode: "none", startedAt: 0 } } as unknown as AppContext;
    const app = buildServer({ registry: s.home, store: s.store, ingest: s.ingest, mqttConnected: () => true, writeEnabled: false, logLevel: "silent", extend: (a) => registerApi(a, ctx) });
    expect((await app.inject("/api/zigbee")).json()).toMatchObject({ configured: false, devices: [] });
    expect((await app.inject({ method: "POST", url: "/api/zigbee/permit-join", ...json({}) })).statusCode).toBe(409);
    await app.close();
  });
});

describe("Zigbee : volets (expose « cover »)", () => {
  const shutter = [
    {
      type: "cover",
      features: [
        { type: "enum", name: "state", property: "state", access: 3, values: ["OPEN", "CLOSE", "STOP"] },
        { type: "numeric", name: "position", property: "position", access: 7, value_min: 0, value_max: 100, unit: "%" },
      ],
    },
    { type: "numeric", name: "linkquality", property: "linkquality", access: 1 },
  ];
  const simple = [{ type: "cover", features: [{ type: "enum", name: "state", property: "state", access: 3, values: ["OPEN", "CLOSE"] }] }];

  it("reconnaît le volet, sa position et ce qu'il sait faire", () => {
    expect(suggestKind({ type: "Router", definition: { exposes: shutter } })).toBe("cover");
    expect(readingKeysFromExposes(shutter)).toContain("position");
    expect(actionSetFromControls(controlsFromExposes(shutter))).toEqual({ cover: { stop: true } });
    expect(actionSetFromControls(controlsFromExposes(simple))).toEqual({ cover: { stop: false } });
    expect(stateToReadings({ state: "OPEN", position: 37, moving: "UP" }, shutter)).toMatchObject({ position: 37, moving: "opening" });
    expect(stateToReadings({ state: "CLOSE" }, simple)).toMatchObject({ position: 0 });
    expect(stateToReadings({ state: "OPEN" }, shutter).on).toBeUndefined();
  });

  it("traduit les ordres : position, arrêt, ouvert / fermé pour un volet sans position", () => {
    const c = controlsFromExposes(shutter).cover!;
    expect(coverBody(c, { position: 40 })).toEqual({ position: 40 });
    expect(coverBody(c, { stop: true })).toEqual({ state: "STOP" });
    const s = controlsFromExposes(simple).cover!;
    expect(coverBody(s, { position: 0 })).toEqual({ state: "CLOSE" });
    expect(coverBody(s, { position: 100 })).toEqual({ state: "OPEN" });
    expect(() => coverBody(s, { position: 50 })).toThrow(/en entier/);
    expect(() => coverBody(s, { stop: true })).toThrow(/arrêter/);
  });
});

describe("Zigbee : lumières (expose « light »)", () => {
  const bulb = [
    {
      type: "light",
      features: [
        { type: "binary", name: "state", property: "state", access: 7, value_on: "ON", value_off: "OFF" },
        { type: "numeric", name: "brightness", property: "brightness", access: 7, value_min: 0, value_max: 254 },
        { type: "numeric", name: "color_temp", property: "color_temp", access: 7, value_min: 250, value_max: 454 },
        { type: "composite", name: "color_xy", property: "color", access: 7, features: [] },
      ],
    },
  ];

  it("annonce luminosité, blancs en kelvins et couleur", () => {
    expect(suggestKind({ type: "Router", definition: { exposes: bulb } })).toBe("light");
    expect(actionSetFromControls(controlsFromExposes(bulb))).toEqual({ power: true, light: { brightness: true, color: true, kelvin: { min: 2203, max: 4000 } } });
  });

  it("lit l'état : allumée, luminosité en %, blanc ou couleur", () => {
    expect(stateToReadings({ state: "ON", brightness: 127, color_temp: 370, color_mode: "color_temp" }, bulb)).toMatchObject({ on: true, brightness: 50, colorTemp: 2703, lightMode: "white" });
    const c = stateToReadings({ state: "ON", brightness: 254, color_mode: "xy", color: { x: 0.701, y: 0.299 } }, bulb);
    expect(c).toMatchObject({ lightMode: "color" });
    expect(String(c.color)).toMatch(/^#ff/);
  });

  it("traduit l'ordre « light »", () => {
    const k = controlsFromExposes(bulb);
    expect(lightBody(k.state, k.light!, { brightness: 50, kelvin: 2700 })).toEqual({ state: "ON", brightness: 127, color_temp: 370 });
    expect(lightBody(k.state, k.light!, { color: "#ff0000" })).toEqual({ state: "ON", color: { hex: "#ff0000" } });
    expect(lightBody(k.state, k.light!, { kelvin: 6500 })).toEqual({ state: "ON", color_temp: 250 });
    expect(lightBody(k.state, k.light!, { on: false })).toEqual({ state: "OFF" });
  });
});

describe("Journal brut du Zigbee", () => {
  it("ne garde que la dernière copie des « photos » du pont, et tout l'historique du reste", () => {
    // Maison d'essai, déc. 2026 : la liste des appareils (40 Ko) rangée 737 fois, la base grossissait de plusieurs Mo par jour.
    const { store, transport, tick } = bridgeSetup();
    for (let i = 0; i < 5; i++) {
      transport.emit("zigbee2mqtt/bridge/devices", BRIDGE_DEVICES);
      transport.emit("zigbee2mqtt/bridge/info", { version: "2.6.0", restart_required: false, passe: i });
      transport.emit("zigbee2mqtt/bridge/health", { healthy: true, passe: i });
      transport.emit("zigbee2mqtt/bridge/event", { type: "device_announce", data: { ieee_address: IEEE.aqara, passe: i } });
      transport.emit("zigbee2mqtt/bridge/state", { state: "online" });
      transport.emit("zigbee2mqtt/Sonde Hugo", { temperature: 18 + i });
      tick(60_000);
    }
    const counts = new Map(store.topicSummary().map((t) => [t.topic, t]));
    expect(counts.get("zigbee2mqtt/bridge/devices")!.count).toBe(1);
    expect(counts.get("zigbee2mqtt/bridge/info")!.count).toBe(1);
    expect(counts.get("zigbee2mqtt/bridge/health")!.count).toBe(1);
    // La copie gardée est bien la dernière reçue.
    expect(JSON.parse(counts.get("zigbee2mqtt/bridge/info")!.lastPayload).passe).toBe(4);
    // Ce qui raconte une histoire reste entier : événements, état du pont, mesures des appareils.
    expect(counts.get("zigbee2mqtt/bridge/event")!.count).toBe(5);
    expect(counts.get("zigbee2mqtt/bridge/state")!.count).toBe(5);
    expect(counts.get("zigbee2mqtt/Sonde Hugo")!.count).toBe(5);
  });

  it("fait le ménage des copies déjà empilées dès le premier message suivant", () => {
    const { store, transport } = bridgeSetup();
    for (let i = 0; i < 4; i++) store.recordRaw("zigbee2mqtt/bridge/devices", "[]", true, 1000 + i);
    store.recordRaw("zigbee2mqtt/bridge/event", "{}", false, 1000);
    transport.emit("zigbee2mqtt/bridge/devices", BRIDGE_DEVICES);
    const counts = new Map(store.topicSummary().map((t) => [t.topic, t.count]));
    expect(counts.get("zigbee2mqtt/bridge/devices")).toBe(1);
    expect(counts.get("zigbee2mqtt/bridge/event")).toBe(1);
  });
});

describe("Plusieurs réseaux Zigbee", () => {
  it("lit ZIGBEE_EXTRA", () => {
    expect(parseExtraNetworks("")).toEqual([]);
    expect(parseExtraNetworks("garage=mqtt://192.168.0.49:1883")).toEqual([{ label: "garage", url: "mqtt://192.168.0.49:1883", baseTopic: "zigbee2mqtt" }]);
    expect(parseExtraNetworks(" garage=mqtt://a:1883 , cave=mqtt://b:1883#z2m-cave")).toEqual([
      { label: "garage", url: "mqtt://a:1883", baseTopic: "zigbee2mqtt" },
      { label: "cave", url: "mqtt://b:1883", baseTopic: "z2m-cave" },
    ]);
    expect(() => parseExtraNetworks("garage")).toThrow(/illisible/);
    expect(() => parseExtraNetworks("garage=mqtt://u:p@a:1883")).toThrow(/identifiant/);
  });

  it("appairage sur le réseau voulu : lui seul s'ouvre, et un autre déjà ouvert se referme", () => {
    const { home, transport, bridge } = bridgeSetup();
    const t2 = new FakeTransport();
    const garage = new ZigbeeBridge(t2, { label: "garage", devices: () => home.devices });
    const nets = new ZigbeeNetworks([bridge, garage]);
    const coordinator = BRIDGE_DEVICES.filter((d) => d.type === "Coordinator");
    transport.boot("zigbee2mqtt", coordinator);
    t2.boot("zigbee2mqtt", coordinator);
    const open = () => Object.fromEntries(nets.state().networks.map((n) => [n.id, n.permitJoin.active]));
    expect(nets.state().networks.map((n) => n.id)).toEqual(["principal", "garage"]);

    // Le réseau principal seul : rien ne part vers la clé du garage.
    nets.permitJoin(120, "principal");
    expect(open()).toEqual({ principal: true, garage: false });
    expect(transport.sent.at(-1)).toMatchObject({ topic: "zigbee2mqtt/bridge/request/permit_join", payload: { time: 120, value: true } });
    expect(t2.sent).toHaveLength(0);

    // On change d'avis pour le garage : le principal se referme, sinon l'appareil pourrait encore le rejoindre.
    nets.permitJoin(120, "garage");
    expect(open()).toEqual({ principal: false, garage: true });
    expect(transport.sent.at(-1)).toMatchObject({ payload: { time: 0, value: false } });
    expect(nets.state().permitJoin.active).toBe(true);

    // Sans préciser : tous les réseaux, comme avant.
    nets.permitJoin(120);
    expect(open()).toEqual({ principal: true, garage: true });

    expect(() => nets.permitJoin(120, "grenier")).toThrow(/Réseau Zigbee inconnu : grenier/);
    // Le réseau choisi ne répond pas : l'erreur est dite, on n'ouvre pas un autre réseau à sa place.
    nets.stopJoin();
    t2.connected = false;
    expect(() => nets.permitJoin(120, "garage")).toThrow(/arrêté|ne répond pas/);
    expect(open()).toEqual({ principal: false, garage: false });
  });

  it("réunit les appareils, envoie l'ordre au bon réseau, ouvre l'appairage partout", async () => {
    const { store, home, transport, bridge } = bridgeSetup();
    const t2 = new FakeTransport();
    const garage = new ZigbeeBridge(t2, { label: "garage", devices: () => home.devices });
    const nets = new ZigbeeNetworks([bridge, garage]);
    transport.boot("zigbee2mqtt", BRIDGE_DEVICES.filter((d) => d.ieee_address !== IEEE.plug));
    t2.boot("zigbee2mqtt", BRIDGE_DEVICES.filter((d) => d.ieee_address === IEEE.plug || d.type === "Coordinator"));
    const s = nets.state();
    expect(s.networks.map((n) => n.label)).toEqual([null, "garage"]);
    expect(s.devices.find((d) => d.ieee === IEEE.plug)?.network).toBe("garage");
    expect(s.devices.find((d) => d.ieee === IEEE.aqara)?.network).toBe(null);
    expect(s.devices.filter((d) => d.ieee === IEEE.plug)).toHaveLength(1);

    const plug = home.repo.add({ name: "Porte de garage", kind: "plug", room: "salon", integration: "zigbee", externalId: IEEE.plug });
    const commands = new CommandService(store, [nets], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null, minIntervalMs: 0 });
    await commands.send(plug.id, { action: "power", value: true });
    expect(t2.sent.at(-1)).toEqual({ topic: "zigbee2mqtt/Prise sèche-linge/set", payload: { state: "ON" } });
    expect(transport.sent).toHaveLength(0);

    const seen: string[] = [];
    nets.on("action", (e) => seen.push(e.action));
    t2.emit("zigbee2mqtt/Prise sèche-linge", { action: "single" });
    expect(seen).toEqual(["single"]);

    // Le réseau principal muet n'empêche pas d'appairer sur le garage.
    transport.emit("zigbee2mqtt/bridge/state", { state: "offline" });
    nets.permitJoin(120);
    expect(t2.sent.at(-1)!.topic).toBe("zigbee2mqtt/bridge/request/permit_join");
    expect(nets.state().permitJoin.active).toBe(true);
    expect(nets.state().events.at(-1)!.msg).toMatch(/^Réseau garage : /);
    t2.connected = false;
    expect(() => nets.permitJoin(60)).toThrow(/arrêté|ne répond pas/);
    expect(() => nets.rename("0x0000000000000000", "x")).toThrow(/inconnu/);
  });
});

describe("Appareil passé d'un réseau Zigbee à l'autre", () => {
  it("l'ordre part vers le réseau qui l'a entendu en dernier", async () => {
    const { store, home, transport, bridge, tick } = bridgeSetup();
    const t2 = new FakeTransport();
    const garage = new ZigbeeBridge(t2, { label: "garage", devices: () => home.devices });
    const nets = new ZigbeeNetworks([bridge, garage]);
    const plugDev = BRIDGE_DEVICES.filter((d) => d.ieee_address === IEEE.plug || d.type === "Coordinator");
    transport.boot("zigbee2mqtt", plugDev);
    t2.boot("zigbee2mqtt", plugDev);
    transport.emit("zigbee2mqtt/Prise sèche-linge", { state: "OFF" });
    tick(60_000);
    t2.emit("zigbee2mqtt/Prise sèche-linge", { state: "OFF" });
    const plug = home.repo.add({ name: "Porte", kind: "plug", room: "salon", integration: "zigbee", externalId: IEEE.plug });
    const commands = new CommandService(store, [nets], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null, minIntervalMs: 0 });
    await commands.send(plug.id, { action: "power", value: true });
    expect(t2.sent.at(-1)!.topic).toBe("zigbee2mqtt/Prise sèche-linge/set");
    expect(transport.sent).toHaveLength(0);
    expect(nets.state().devices.filter((d) => d.ieee === IEEE.plug).map((d) => d.network)).toEqual([null, "garage"]);
  });
});

describe("Porte de garage à impulsion (contact sec)", () => {
  it("impulsion = OFF puis ON ; ni marche/arrêt, ni scénario", async () => {
    const { store, home, transport } = bridgeSetup();
    const bridge = new ZigbeeBridge(transport, { devices: () => home.devices, pulseGapMs: 5 });
    transport.boot();
    const gate = home.repo.add({ name: "Porte de garage", kind: "gate", room: "salon", integration: "zigbee", externalId: IEEE.plug });
    const commands = new CommandService(store, [bridge], { enabled: true, getDevice: (id) => home.repo.get(id), listDevices: () => home.devices, getStatus: () => null, minIntervalMs: 0 });
    expect(await commands.actions(gate, true)).toEqual({ pulse: true });
    await commands.send(gate.id, { action: "pulse", value: true });
    expect(transport.sent.map((s) => s.payload)).toEqual([{ state: "OFF" }, { state: "ON" }]);
    await expect(commands.send(gate.id, { action: "power", value: true })).rejects.toThrow(/impulsion/);
    await expect(commands.send(gate.id, { action: "pulse", value: true }, "scénario Départ")).rejects.toThrow(/à la main/);
    expect(transport.sent).toHaveLength(2);
  });
});
