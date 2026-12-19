import { describe, expect, it } from "vitest";
import { AddService } from "../src/add/service.js";
import { Catalog } from "../src/catalog/catalog.js";
import type { Device } from "../src/devices.js";

const catalog = new Catalog(
  {
    generatedAt: "2026-11-20",
    sources: { zwave: "15", zigbee: "26" },
    items: [
      { id: "zwave:010f:0602:1001", p: "zwave", b: "Fibaro", m: "FGWP-102", d: "Metered Wall Plug Switch", t: "plug", z: ["0602:1001", "0602:1003"] },
      { id: "zigbee:sonoff:snzb-02d", p: "zigbee", b: "SONOFF", m: "SNZB-02D", d: "Temperature and humidity sensor", t: "sensor" },
    ],
  },
  [{ id: "zigbee:sonoff:snzb-02d", since: "2026-11-20" }],
);

/** Fausses radios : juste ce que le service leur demande. */
function radios() {
  const zwave = {
    session: { phase: "idle", endsAt: null as number | null, added: [] as number[], hasPin: false, waitingPin: false },
    nodes: [
      { id: 1, controller: true, failed: false, ready: true, manufacturer: "Zooz", product: "ZST39", kind: "controller", suggestedName: "Clé" },
      { id: 2, controller: false, failed: false, ready: true, manufacturer: "Eurotronic", product: "Spirit", kind: "trv", suggestedName: "Radiateur" },
      { id: 6, controller: false, failed: true, ready: true, manufacturer: "Aeotec", product: "Range Extender 7", kind: "repeater", suggestedName: "Répéteur" },
    ] as Array<Record<string, unknown>>,
    raw: new Map<number, Record<string, number>>(),
    pins: [] as string[],
    stopped: 0,
    client: { connected: true, nodes: { get: (id: number) => zwave.raw.get(id) } },
    state: () => ({ session: zwave.session, nodes: { nodes: zwave.nodes } }),
    startInclusion: async () => {
      zwave.session.phase = "inclusion";
    },
    stop: async () => {
      zwave.session.phase = "idle";
      zwave.stopped++;
    },
    setPin: (pin: string) => {
      zwave.pins.push(pin);
      zwave.session.hasPin = true;
    },
  };
  const zigbee = {
    connected: true,
    join: false,
    devices: [{ ieee: "0x00124b0000000001", vendor: "SONOFF", model: "SNZB-02D", description: null, kind: "sensor", owner: { id: "sonde-salon", name: "Sonde salon" }, isNew: false, interviewCompleted: true, interviewing: false, supported: true }] as Array<Record<string, unknown>>,
    state: () => ({ connected: zigbee.connected, bridgeOnline: zigbee.connected, permitJoin: { active: zigbee.join, endsAt: null }, devices: zigbee.devices }),
    opened: [] as Array<string | undefined>,
    permitJoin: (_seconds?: number, network?: string) => {
      zigbee.join = true;
      zigbee.opened.push(network);
    },
    stopJoin: () => {
      zigbee.join = false;
    },
  };
  const wifi = {
    scans: 0,
    discovered: [] as Array<Record<string, unknown>>,
    devices: [] as Array<Record<string, unknown>>,
    state: () => ({ scanning: false, discovered: wifi.discovered, devices: wifi.devices }),
    scan: async () => {
      wifi.scans++;
    },
  };
  return { zwave, zigbee, wifi };
}

const owned: Device[] = [{ id: "trv-salon", name: "Radiateur salon", kind: "trv", room: "salon", integration: "zwave", externalId: "2", nodeId: 2 } as unknown as Device];

function service(r: ReturnType<typeof radios>, clock = { t: 1_000_000 }) {
  return new AddService({ zwave: r.zwave as never, zigbee: r.zigbee as never, wifi: r.wifi as never, catalog, devices: () => owned, now: () => clock.t });
}

describe("ajouter un appareil : une seule recherche pour toutes les radios", () => {
  it("met tout à l'écoute d'un coup, puis s'arrête proprement", async () => {
    const r = radios();
    const add = service(r);
    expect(add.state()).toMatchObject({ active: false, found: [] });
    const s = await add.start();
    expect(s).toMatchObject({ active: true, radios: { zwave: { available: true, listening: true }, zigbee: { listening: true }, wifi: { available: true } } });
    expect(s.endsAt! - s.startedAt!).toBe(4 * 60_000);
    expect(r.wifi.scans).toBe(1);
    const stopped = await add.stop();
    expect(stopped.active).toBe(false);
    expect(r.zwave.stopped).toBe(1);
    expect(r.zigbee.join).toBe(false);
  });

  it("une radio absente ou muette n'empêche pas les autres", async () => {
    const r = radios();
    r.zigbee.connected = false;
    const s = await service(r).start();
    expect(s.radios.zigbee).toMatchObject({ listening: false, error: "La clé Zigbee ne répond pas." });
    expect(s.radios.zwave.listening).toBe(true);
    const alone = new AddService({ catalog, devices: () => [] });
    await expect(alone.start()).rejects.toThrow(/Aucune clé radio/);
    expect(alone.state().radios.zwave.available).toBe(false);
  });

  it("ne cherche que le protocole de la fiche du catalogue quand on vient de là", async () => {
    const r = radios();
    const s = await service(r).start("zigbee");
    expect(s.radios.zigbee.listening).toBe(true);
    expect(r.zwave.session.phase).toBe("idle");
    expect(r.wifi.scans).toBe(0);
  });

  it("plusieurs clés Zigbee : la recherche n'écoute que le réseau choisi, ou tous si on ne choisit pas", async () => {
    const r = radios();
    const add = service(r);
    await add.start("zigbee", "principal");
    expect(r.zigbee.opened).toEqual(["principal"]);
    await add.stop();
    await add.start();
    expect(r.zigbee.opened).toEqual(["principal", undefined]);
  });

  it("la recherche se termine toute seule au bout de 4 minutes", async () => {
    const r = radios();
    const clock = { t: 1_000_000 };
    const add = service(r, clock);
    await add.start();
    clock.t += 4 * 60_000 + 1;
    expect(add.state().active).toBe(false);
  });

  it("liste les appareils trouvés : type deviné, nom proposé, fiche du catalogue", async () => {
    const r = radios();
    const add = service(r);
    await add.start();
    // Une prise Fibaro vient d'arriver en Z-Wave, encore en train de se présenter.
    r.zwave.nodes.push({ id: 22, controller: false, failed: false, ready: false, manufacturer: "Fibaro", product: "Wall Plug", kind: "plug", suggestedName: "Prise 22" });
    r.zwave.raw.set(22, { manufacturerId: 0x010f, productType: 0x0602, productId: 0x1003 });
    r.zwave.session.added.push(22);
    // Une sonde Zigbee vient de rejoindre le réseau.
    r.zigbee.devices.push({ ieee: "0x00124b0000000002", vendor: "SONOFF", model: "SNZB-02D", description: "Sonde", kind: "sensor", owner: null, isNew: true, interviewCompleted: true, interviewing: false, supported: true });
    // Une ampoule vue sur le Wi-Fi.
    r.wifi.discovered.push({ id: "wiz-a1b2c3", type: "wiz", name: "WiZ c3", host: "192.168.1.50", model: null, known: false, seenAt: 1_000_500 });
    const found = add.state().found;
    expect(found.map((f) => f.ref).sort()).toEqual(["wifi:wiz-a1b2c3", "zigbee:0x00124b0000000002", "zwave:22"]);
    const plug = found.find((f) => f.ref === "zwave:22")!;
    expect(plug).toMatchObject({ title: "Fibaro Wall Plug", kind: "plug", kindLabel: "Prise", suggestedName: "Prise 22", ready: false, fresh: true, catalog: { id: "zwave:010f:0602:1001", level: "compatible" } });
    expect(plug.note).toMatch(/se présente/);
    expect(found.find((f) => f.protocol === "zigbee")).toMatchObject({ title: "SONOFF SNZB-02D", kindLabel: "Capteur", ready: true, fresh: true, catalog: { level: "verified" }, note: null });
    expect(found.find((f) => f.protocol === "wifi")).toMatchObject({ kind: "light", kindLabel: "Ampoule", fresh: true });
    // Ce qui est déjà rangé dans une pièce, la clé et un vieux nœud muet n'apparaissent pas.
    expect(found.some((f) => ["zwave:1", "zwave:2", "zwave:6", "zigbee:0x00124b0000000001"].includes(f.ref))).toBe(false);
  });

  it("demande le code d'un appareil sécurisé seulement quand il le réclame", async () => {
    const r = radios();
    const add = service(r);
    await add.start();
    expect(add.state().needsPin).toBe(false);
    r.zwave.session.waitingPin = true;
    expect(add.state().needsPin).toBe(true);
    expect(add.pin("12345").needsPin).toBe(false);
    expect(r.zwave.pins).toEqual(["12345"]);
  });
});
