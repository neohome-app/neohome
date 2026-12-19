import { describe, expect, it } from "vitest";
import { LinkWatch, type WatchRoom } from "../src/health/watch.js";

const MIN = 60e3;

function make() {
  let t = 1_800_000_000_000;
  const seen: Record<string, number> = { "trv-salon": t };
  let rooms: WatchRoom[] = [{ room: "salon", name: "Salon-cuisine", lastError: null, sensorName: "Sonde t° Salon", sensorFallback: null }];
  const sent: Array<{ title: string; level: string; message: string }> = [];
  const w = new LinkWatch({
    now: () => t,
    startedAt: t - 60 * MIN,
    devices: () => [{ id: "trv-salon", name: "Radiateur salon", kind: "trv", integration: "zwave" } as never],
    lastSeen: (id) => seen[id] ?? null,
    rooms: () => rooms,
    notify: (n) => sent.push(n),
  });
  return {
    w,
    sent,
    advance: (ms: number) => (t += ms),
    see: () => (seen["trv-salon"] = t),
    setRooms: (r: WatchRoom[]) => (rooms = r),
  };
}

describe("surveillance des liaisons", () => {
  it("Z-Wave muet 15 min : une alerte, puis « réglé » quand ça revient", () => {
    const m = make();
    m.w.tick();
    expect(m.sent).toEqual([]);
    m.advance(16 * MIN);
    m.w.tick();
    m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "Z-Wave muet", level: "alert" });
    expect(m.w.items().map((i) => i.id)).toContain("watch:zwave-silent");
    m.see();
    m.w.tick();
    expect(m.sent[1]).toMatchObject({ title: "Z-Wave muet : réglé", level: "info" });
    expect(m.w.items()).toEqual([]);
  });

  it("Z-Wave muet : une maison avec seulement des appareils sur pile attend 65 min", () => {
    let t = 1_800_000_000_000;
    const seen: Record<string, number> = { multi: t };
    const sent: Array<{ title: string }> = [];
    const w = new LinkWatch({
      now: () => t,
      startedAt: t - 60 * MIN,
      devices: () => [{ id: "multi", name: "MultiSensor", kind: "motion", integration: "zwave" } as never],
      lastSeen: (id) => seen[id] ?? null,
      battery: () => 100,
      rooms: () => [],
      notify: (n) => sent.push(n),
    });
    t += 60 * MIN;
    w.tick();
    expect(sent).toEqual([]);
    seen.multi = t;
    t += 64 * MIN;
    w.tick();
    expect(sent).toEqual([]);
    t += 2 * MIN;
    w.tick();
    expect(sent[0]).toMatchObject({ title: "Z-Wave muet" });
  });

  it("Z-Wave muet : un seul appareil sur secteur suffit pour garder 15 min", () => {
    let t = 1_800_000_000_000;
    const sent: Array<{ title: string }> = [];
    const w = new LinkWatch({
      now: () => t,
      startedAt: t - 60 * MIN,
      devices: () => [
        { id: "multi", name: "MultiSensor", kind: "motion", integration: "zwave" } as never,
        { id: "prise", name: "Prise", kind: "plug", integration: "zwave" } as never,
      ],
      lastSeen: () => t - 16 * MIN,
      battery: (id) => (id === "multi" ? 100 : null),
      rooms: () => [],
      notify: (n) => sent.push(n),
    });
    w.tick();
    expect(sent[0]).toMatchObject({ title: "Z-Wave muet" });
  });

  it("ordres du chauffage en échec : alerte après 10 min seulement", () => {
    const m = make();
    m.setRooms([{ room: "salon", name: "Salon-cuisine", lastError: "Radiateur salon : fetch failed", sensorName: null, sensorFallback: null }]);
    m.w.tick();
    m.see();
    m.advance(5 * MIN);
    m.see();
    m.w.tick();
    expect(m.sent).toEqual([]);
    expect(m.w.items()[0]).toMatchObject({ id: "watch:heating-commands", level: "warn" });
    m.advance(6 * MIN);
    m.see();
    m.w.tick();
    expect(m.sent[0]).toMatchObject({ title: "Chauffage non piloté", level: "alert" });
    expect(m.sent[0]!.message).toContain("Salon-cuisine");
  });

  it("sonde muette : alerte après 15 min, une seule fois", () => {
    const m = make();
    m.setRooms([{ room: "salon", name: "Salon-cuisine", lastError: null, sensorName: "Sonde t° Salon", sensorFallback: "la sonde n'a rien envoyé depuis 1 h" }]);
    for (let i = 0; i < 20; i++) {
      m.see();
      m.w.tick();
      m.advance(MIN);
    }
    expect(m.sent.filter((s) => s.title === "Sonde muette")).toHaveLength(1);
  });
});

describe("surveillance Zigbee (leçons du 14/12)", () => {
  function zig() {
    let t = 1_800_000_000_000;
    const nets = [
      { label: null as string | null, connected: true, bridgeOnline: true },
      { label: "garage", connected: true, bridgeOnline: true },
    ];
    const seen: Record<string, number> = { "sonde-cuisine": t, "sonde-jade": t };
    const sent: Array<{ title: string; level: string; message: string; url?: string }> = [];
    let saved: string[] = [];
    let list = [
      { id: "sonde-cuisine", name: "Sonde de température", kind: "sensor", integration: "zigbee", room: "cuisine" },
      { id: "sonde-jade", name: "Sonde de température", kind: "sensor", integration: "zigbee", room: "chambre-jade" },
      { id: "bouton", name: "Bouton porte de garage", kind: "button", integration: "zigbee", room: "garage" },
    ];
    /** Un NeoHome qui démarre maintenant, avec ce que le précédent a gardé en mémoire (comme après une mise à jour). */
    const boot = (startedAt = t) =>
      new LinkWatch({
        now: () => t,
        startedAt,
        devices: () => list as never,
        lastSeen: (id) => seen[id] ?? null,
        rooms: () => [],
        zigbeeNetworks: () => nets,
        roomName: (id) => ({ cuisine: "Cuisine", "chambre-jade": "Chambre de Jade" })[id] ?? id,
        memory: { get: () => saved, set: (ids) => (saved = ids) },
        notify: (n) => sent.push(n),
      });
    const w = boot(t - 60 * MIN);
    return { w, boot, sent, nets, seen, advance: (ms: number) => (t += ms), now: () => t, remove: (id: string) => (list = list.filter((d) => d.id !== id)), saved: () => saved };
  }

  it("réseau du garage coupé plus de 5 min : une alerte qui le nomme, puis « réglé »", () => {
    const m = zig();
    m.nets[1]!.connected = false;
    m.w.tick();
    m.advance(4 * MIN);
    m.w.tick();
    expect(m.sent).toEqual([]); // une machine qui redémarre ne déclenche rien
    m.advance(2 * MIN);
    m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "Zigbee « garage » coupé", level: "alert" });
    expect(m.sent[0]!.message).toMatch(/changé d'adresse/);
    m.nets[1]!.connected = true;
    m.w.tick();
    expect(m.sent[1]).toMatchObject({ title: "Zigbee « garage » coupé : réglé", level: "info" });
  });

  it("sonde Zigbee muette plus de 2 h : alerte avec le nom de la pièce ; les boutons ne comptent pas", () => {
    const m = zig();
    m.advance(119 * MIN);
    m.seen["sonde-jade"] = m.now();
    m.w.tick();
    expect(m.sent).toEqual([]);
    m.advance(2 * MIN);
    m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ title: "Sonde muette : Cuisine", level: "alert" });
    expect(m.sent[0]!.message).toMatch(/^Sonde de température \(Cuisine\)/);
    expect(m.sent[0]!.message).not.toMatch(/Bouton/);
    m.seen["sonde-cuisine"] = m.now();
    m.w.tick();
    expect(m.sent[1]).toMatchObject({ title: "Sonde muette : Cuisine : réglé", level: "info" });
    expect(m.sent[1]!.message).toBe("Sonde de température (Cuisine) transmet de nouveau.");
  });

  it("une seconde sonde lâche pendant que la première est déjà signalée : elle s'annonce aussi (15/12)", () => {
    const m = zig();
    m.advance(60 * MIN);
    m.seen["sonde-jade"] = m.now(); // la cuisine s'est tue au départ, Jade une heure plus tard
    m.advance(61 * MIN);
    m.w.tick();
    expect(m.sent.map((n) => n.title)).toEqual(["Sonde muette : Cuisine"]);
    m.advance(60 * MIN);
    m.w.tick();
    expect(m.sent.map((n) => n.title)).toEqual(["Sonde muette : Cuisine", "Sonde muette : Chambre de Jade"]);
    expect(m.sent[1]!.url).toBe("/#/appareils/sonde-jade");
    // Chacune a son « de retour ».
    m.seen["sonde-jade"] = m.now();
    m.w.tick();
    expect(m.sent[2]).toMatchObject({ title: "Sonde muette : Chambre de Jade : réglé" });
    expect(m.w.items().map((i) => i.id)).toEqual(["watch:zigbee-sensor-silent:sonde-cuisine"]);
  });

  it("le message donne la vraie durée du silence, pas « plus de 2 h »", () => {
    const m = zig();
    m.advance(26 * 60 * MIN);
    m.seen["sonde-jade"] = m.now();
    m.w.tick();
    expect(m.sent[0]!.message).toMatch(/plus rien reçu depuis 26 h\./);
    expect(m.sent[0]!.message).toMatch(/limite de portée/);
  });

  it("après une mise à jour de NeoHome : une sonde déjà signalée n'est pas ré-annoncée, et son retour l'est", () => {
    const m = zig();
    m.advance(121 * MIN);
    m.seen["sonde-jade"] = m.now();
    m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.saved()).toEqual(["zigbee-sensor-silent:sonde-cuisine"]);
    // Redémarrage : le nouveau NeoHome relit ce qui était déjà signalé.
    const w2 = m.boot();
    w2.tick();
    expect(w2.items().map((i) => i.id)).toEqual(["watch:zigbee-sensor-silent:sonde-cuisine"]); // toujours visible dans Santé, tout de suite
    m.advance(3 * 60 * MIN);
    m.seen["sonde-jade"] = m.now();
    w2.tick();
    expect(m.sent).toHaveLength(1); // pas de seconde alerte 2 h après le redémarrage
    m.seen["sonde-cuisine"] = m.now();
    w2.tick();
    expect(m.sent[1]).toMatchObject({ title: "Sonde muette : Cuisine : réglé" });
    expect(m.saved()).toEqual([]);
  });

  it("après un redémarrage, une sonde pas encore signalée a de nouveau 2 h devant elle", () => {
    const m = zig();
    m.advance(90 * MIN);
    const w2 = m.boot();
    m.advance(60 * MIN);
    m.seen["sonde-jade"] = m.now();
    w2.tick();
    expect(m.sent).toEqual([]); // 2 h 30 de silence, mais NeoHome était arrêté entre-temps
    m.advance(61 * MIN);
    m.seen["sonde-jade"] = m.now();
    w2.tick();
    expect(m.sent.map((n) => n.title)).toEqual(["Sonde muette : Cuisine"]);
  });

  it("réseau Zigbee coupé : pas une alerte par sonde en plus, et 2 h de délai au retour du réseau", () => {
    const m = zig();
    m.nets[0]!.connected = false;
    m.w.tick();
    m.advance(3 * 60 * MIN);
    m.w.tick();
    expect(m.sent.map((n) => n.title)).toEqual(["Zigbee coupé"]); // les deux sondes sont muettes depuis 3 h, mais c'est le réseau qui est annoncé
    m.nets[0]!.connected = true;
    m.w.tick();
    expect(m.sent.map((n) => n.title)).toEqual(["Zigbee coupé", "Zigbee coupé : réglé"]);
    m.advance(119 * MIN);
    m.w.tick();
    expect(m.sent).toHaveLength(2);
    m.advance(2 * MIN);
    m.seen["sonde-jade"] = m.now();
    m.w.tick();
    expect(m.sent[2]).toMatchObject({ title: "Sonde muette : Cuisine" });
  });

  it("une sonde signalée puis supprimée : oubliée sans « de retour », et sa ligne quitte la page Santé", () => {
    const m = zig();
    m.advance(121 * MIN);
    m.seen["sonde-jade"] = m.now();
    m.w.tick();
    expect(m.sent).toHaveLength(1);
    m.remove("sonde-cuisine");
    m.w.tick();
    expect(m.sent).toHaveLength(1);
    expect(m.w.items()).toEqual([]);
    expect(m.saved()).toEqual([]);
  });
});
