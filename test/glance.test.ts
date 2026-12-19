import { describe, expect, it } from "vitest";
import type { Device } from "../src/devices.js";
import { glanceOf, presenceOf } from "../src/http/glance.js";

const dev = (kind: string, more: Partial<Device> = {}) => ({ id: "x", name: "Truc", kind, room: "salon", integration: "zigbee", externalId: "1", nodeId: null, critical: false, ...more }) as Device;

describe("chaudière lue par son port de service", () => {
  const boiler = { id: "chaudiere", name: "Chaudière", kind: "boiler", room: "sous-sol", integration: "viessmann", externalId: "192.168.0.50", nodeId: null, critical: false } as Parameters<typeof glanceOf>[0];
  it("dit ce qu'elle fait et ne compte pas parmi « ce qui est allumé »", () => {
    expect(glanceOf(boiler, { burnerOn: true, burnerPower: 11, activity: "heating", hotWaterTemp: 45 })).toMatchObject({ icon: "boiler", on: true, steady: true, toggle: false, text: "chauffe la maison, 11 %, eau à 45 °C" });
    expect(glanceOf(boiler, { burnerOn: true, activity: "hotWater", hotWaterTemp: 41.6 })).toMatchObject({ on: true, text: "chauffe l'eau, eau à 42 °C" });
    expect(glanceOf(boiler, { burnerOn: false, activity: "idle" })).toMatchObject({ on: false, text: "en veille" });
    expect(glanceOf(boiler, { burnerOn: true, activity: "heating" }, { offline: true })).toMatchObject({ text: "ne répond pas" });
  });
});

describe("un appareil en un coup d'œil", () => {
  it("dit d'une lampe si elle est allumée, et à combien", () => {
    expect(glanceOf(dev("light"), { on: true, brightness: 40 }, { canPower: true })).toMatchObject({ icon: "light", on: true, toggle: true, text: "allumée, 40 %" });
    expect(glanceOf(dev("light"), { on: false })).toMatchObject({ on: false, toggle: false, text: "éteinte" });
  });

  it("ne propose jamais de couper d'un appui un appareil critique ou muet", () => {
    expect(glanceOf(dev("plug", { critical: true }), { on: true, powerW: 61.4 }, { canPower: true })).toMatchObject({ icon: "plug", toggle: false, text: "allumée, 61 W" });
    expect(glanceOf(dev("plug"), { on: true }, { canPower: true, offline: true })).toMatchObject({ offline: true, toggle: false, text: "ne répond pas" });
  });

  it("reconnaît la présence, qu'elle vienne du Z-Wave ou du Zigbee", () => {
    expect(presenceOf(dev("sensor"), { motion: 8 })).toBe(true);
    expect(presenceOf(dev("sensor"), { motion: 0 })).toBe(false);
    expect(presenceOf(dev("sensor"), { occupancy: true })).toBe(true);
    expect(presenceOf(dev("sensor"), { temperature: 20 })).toBeNull();
    expect(glanceOf(dev("sensor"), { motion: 8, temperature: 21 })).toMatchObject({ icon: "presence", on: true, text: "quelqu'un" });
    expect(glanceOf(dev("sensor"), { temperature: 21 })).toMatchObject({ icon: "sensor", on: null });
  });

  it("montre une caméra masquée, un volet, une vanne qui chauffe", () => {
    expect(glanceOf(dev("camera"), { camPrivate: true })).toMatchObject({ icon: "camera", on: false, text: "masquée" });
    expect(glanceOf(dev("camera"), {})).toMatchObject({ on: true, text: "filme" });
    expect(glanceOf(dev("cover"), { position: 30 })).toMatchObject({ icon: "cover", on: true, text: "ouvert à 30 %" });
    // Volet qui annonce son mouvement (passerelle iDiamant, HomeKit) : on le dit, plutôt que la position.
    expect(glanceOf(dev("cover"), { position: 30, moving: "opening" })).toMatchObject({ text: "en montée" });
    expect(glanceOf(dev("cover"), { position: 30, moving: "closing" })).toMatchObject({ text: "en descente" });
    expect(glanceOf(dev("cover"), { position: 19, moving: "stopped" })).toMatchObject({ text: "ouvert à 19 %" });
    expect(glanceOf(dev("trv"), { valvePosition: 40, temperature: 19.5 })).toMatchObject({ icon: "heat", on: true, text: "chauffe, 19,5 °C" });
  });

  it("laisse de côté ce qui ne fait que tenir le réseau", () => {
    expect(glanceOf(dev("controller"), {})).toBeNull();
    expect(glanceOf(dev("repeater"), {})).toBeNull();
  });
});
