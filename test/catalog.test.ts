import { describe, expect, it } from "vitest";
import { Catalog, loadCatalog, type CatalogFile } from "../src/catalog/catalog.js";
import { capabilitiesFromExposes, fold, normalizeBrand, typeFromExposes, typeFromText, zigbeeId, zwaveId } from "../src/catalog/classify.js";

describe("catalogue : rangement d'une fiche", () => {
  it("normalise les marques : un fabricant n'apparaît qu'une fois", () => {
    expect(normalizeBrand("Fibargroup")).toBe("Fibaro");
    expect(normalizeBrand("FIBARO")).toBe("Fibaro");
    expect(normalizeBrand("AEON Labs")).toBe("Aeotec");
    expect(normalizeBrand("Aeotec Ltd.")).toBe("Aeotec");
    expect(normalizeBrand("Eurotronics")).toBe("Eurotronic");
    expect(normalizeBrand("Sonoff")).toBe("SONOFF");
    expect(normalizeBrand("Zooz")).toBe("Zooz");
    expect(normalizeBrand("Remotec Technology Ltd")).toBe("Remotec");
    expect(normalizeBrand("  ")).toBe("Inconnu");
  });

  it("devine le type à partir de la description", () => {
    expect(typeFromText("Thermostatic Valve")).toBe("heating");
    expect(typeFromText("Metered Wall Plug Switch")).toBe("plug");
    expect(typeFromText("Door/Window Sensor 7")).toBe("contact");
    expect(typeFromText("MultiSensor 6")).toBe("motion");
    expect(typeFromText("Roller Shutter 3")).toBe("cover");
    expect(typeFromText("Dimmer 2")).toBe("light");
    expect(typeFromText("Range Extender 7")).toBe("repeater");
    expect(typeFromText("Flood Sensor")).toBe("leak");
    expect(typeFromText("Double Switch 2")).toBe("switch");
    expect(typeFromText("Z-Stick Gen5 USB Controller")).toBe("other");
  });

  it("devine le type et les capacités d'un appareil Zigbee", () => {
    const props = new Set(["temperature", "humidity", "battery"]);
    expect(typeFromExposes(["numeric", "numeric"], props, "Temperature and humidity sensor")).toBe("sensor");
    expect(capabilitiesFromExposes(["numeric"], props)).toEqual(["temperature", "humidity", "battery"]);
    expect(typeFromExposes(["switch", "numeric"], new Set(["state", "power", "energy"]), "Smart plug (with power monitoring)")).toBe("plug");
    expect(typeFromExposes(["switch"], new Set(["state"]), "1 gang switch module")).toBe("switch");
    expect(typeFromExposes(["climate"], new Set(["occupied_heating_setpoint", "local_temperature"]), "Radiator valve")).toBe("heating");
    expect(capabilitiesFromExposes(["light"], new Set(["state", "brightness", "color_temp"]))).toEqual(["onoff", "dim", "white"]);
    expect(typeFromExposes(["numeric"], new Set(["action", "battery"]), "Wireless button")).toBe("remote");
    expect(typeFromExposes(["numeric"], new Set<string>(), "Lixee ZLinky")).toBe("meter");
  });

  it("fabrique des identifiants stables", () => {
    expect(zwaveId("0x010f", "0x0602", "0x1001")).toBe("zwave:010f:0602:1001");
    expect(zwaveId(0x148, 3, 1)).toBe("zwave:0148:0003:0001");
    expect(zigbeeId("SONOFF", "SNZB-02D")).toBe("zigbee:sonoff:snzb-02d");
    expect(fold("Éclairage  LED/RGBW")).toBe("eclairage led rgbw");
  });
});

const sample: CatalogFile = {
  generatedAt: "2026-11-20",
  sources: { zwave: "15.32.4", zigbee: "26.135.0" },
  items: [
    { id: "zwave:010f:0602:1001", p: "zwave", b: "Fibaro", m: "FGWP-102", d: "Metered Wall Plug Switch", t: "plug", z: ["0602:1001", "0602:1003"], inc: "Triple click the B-button." },
    { id: "zwave:0148:0003:0001", p: "zwave", b: "Eurotronic", m: "Spirit", d: "Thermostatic Valve", t: "heating", z: ["0003:0001"] },
    { id: "zigbee:sonoff:snzb-02d", p: "zigbee", b: "SONOFF", m: "SNZB-02D", d: "Temperature and humidity sensor with screen", t: "sensor", c: ["temperature", "humidity", "battery"] },
    { id: "zigbee:ikea:e2206", p: "zigbee", b: "IKEA", m: "E2206", d: "INSPELNING smart plug (EU)", t: "plug", c: ["onoff", "power", "energy"] },
    { id: "zigbee:ikea:led1545g12", p: "zigbee", b: "IKEA", m: "LED1545G12", d: "TRADFRI bulb E27, white spectrum", t: "light", c: ["onoff", "dim", "white"] },
  ],
};

describe("catalogue : recherche et fiches", () => {
  const catalog = new Catalog(sample, [{ id: "zwave:0148:0003:0001", since: "2026-11-20", notes: "En service.", pairing: "Appuie sur le bouton central." }]);

  it("cherche sans accents ni casse, sur la marque, la référence, la description et le type", () => {
    expect(catalog.search({ q: "ikea" }).total).toBe(2);
    expect(catalog.search({ q: "IKEA prise" }).items.map((i) => i.model)).toEqual(["E2206"]);
    expect(catalog.search({ q: "éclairage" }).items.map((i) => i.model)).toEqual(["LED1545G12"]);
    expect(catalog.search({ q: "snzb" }).items[0]).toMatchObject({ brand: "SONOFF", protocol: "zigbee", typeLabel: "Capteur", level: "compatible" });
    expect(catalog.search({ q: "introuvable" })).toEqual({ total: 0, items: [] });
  });

  it("filtre par marque, type, protocole et « vérifiés seulement », les vérifiés en tête", () => {
    expect(catalog.search().items[0]).toMatchObject({ model: "Spirit", level: "verified" });
    expect(catalog.search({ type: "plug" }).items.map((i) => i.brand)).toEqual(["Fibaro", "IKEA"]);
    expect(catalog.search({ type: "plug", protocol: "zwave" }).total).toBe(1);
    expect(catalog.search({ brand: "IKEA" }).total).toBe(2);
    expect(catalog.search({ verified: true }).items.map((i) => i.id)).toEqual(["zwave:0148:0003:0001"]);
    expect(catalog.search({ limit: 2, offset: 4 }).items).toHaveLength(1);
  });

  it("donne les filtres disponibles", () => {
    const f = catalog.facets();
    expect(f).toMatchObject({ total: 5, verified: 1, protocols: { zwave: 2, zigbee: 3 } });
    expect(f.brands.map((b) => `${b.name}:${b.count}`)).toEqual(["Eurotronic:1", "Fibaro:1", "IKEA:2", "SONOFF:1"]);
    expect(f.types.map((t) => t.type)).toEqual(["heating", "plug", "light", "sensor"]);
  });

  it("ouvre une fiche : capacités en clair, appairage, niveau", () => {
    expect(catalog.get("zigbee:sonoff:snzb-02d")).toMatchObject({ capabilities: ["Température", "Humidité", "Pile"], level: "compatible", pairing: { ours: null, manufacturer: null } });
    const spirit = catalog.get("zwave:0148:0003:0001")!;
    expect(spirit).toMatchObject({ level: "verified", verifiedSince: "2026-11-20", notes: "En service.", pairing: { ours: "Appuie sur le bouton central." } });
    expect(spirit.pairing.steps.length).toBeGreaterThan(1);
    expect(catalog.get("zwave:010f:0602:1001")?.pairing.manufacturer).toBe("Triple click the B-button.");
    expect(catalog.get("inconnu")).toBeNull();
  });

  it("retrouve la fiche d'un appareil qui vient d'être appairé", () => {
    expect(catalog.findZwave(0x010f, 0x0602, 0x1003)?.model).toBe("FGWP-102");
    expect(catalog.findZwave(0x0148, 3, 1)?.level).toBe("verified");
    expect(catalog.findZwave(1, 2, 3)).toBeNull();
    expect(catalog.findZigbee("SONOFF", "SNZB-02D")?.id).toBe("zigbee:sonoff:snzb-02d");
    expect(catalog.findZigbee("Inconnu", "X")).toBeNull();
  });
});

describe("catalogue livré avec NeoHome", () => {
  const catalog = loadCatalog();

  it("contient les deux bases et les appareils de la maison, marqués vérifiés", () => {
    const f = catalog.facets();
    expect(f.protocols.zwave).toBeGreaterThan(2000);
    expect(f.protocols.zigbee).toBeGreaterThan(4000);
    expect(f.verified).toBe(7);
    for (const q of ["spirit", "fgt-001", "fgwp-102", "wave plug s", "snzb-02d", "zlinky", "range extender 7"]) {
      const hit = catalog.search({ q, verified: true });
      expect([q, hit.total]).toEqual([q, 1]);
    }
    expect(catalog.findZwave(0x0460, 0x0002, 0x0087)?.level).toBe("verified");
  });

  it("un catalogue absent ne casse rien", () => {
    expect(loadCatalog("/dossier/absent").size).toBe(0);
  });
});
