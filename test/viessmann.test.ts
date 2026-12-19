import { createServer, connect, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { hex, P300Error, P300Link, readRequest, takeResponse, writeRequest } from "../src/viessmann/p300.js";
import { activityOf, CLOCK, decodeClock, decodeFault, familyOf, POINTS } from "../src/viessmann/points.js";
import { parseAddress, SettingError, VIESSMANN_DEVICE, ViessmannService } from "../src/viessmann/service.js";
import { SETTINGS } from "../src/viessmann/points.js";

const bytes = (s: string) => Buffer.from(s.replace(/\s+/g, ""), "hex");

/** Le relevé fait sur la Vitodens 222-F du 21, le 09/12/2026 à 18 h 29 (octets tels que reçus). */
const RELEVE: Record<number, string> = {
  0x00f8: "20 CB 28 CB 00 00 01 0A",
  0x0800: "21 00", 0x0802: "6D 01", 0x0804: "C2 01", 0x0808: "3C 01", 0x2544: "70 01",
  0xa38f: "16", 0x0842: "01", 0x7660: "01", 0x0a3c: "3C", 0x0a10: "01",
  0x088a: "56 87 00 00", 0x08a7: "F7 F6 40 05",
  0x6300: "2D", 0x2306: "17", 0x2307: "15", 0x2323: "02", 0x2302: "00", 0x2303: "00", 0x27d3: "06", 0x27d4: "00",
  0x088e: "20 26 12 09 03 18 04 53",
  0x7507: "FD 20 22 09 24 06 15 57 28", 0x7510: "F1 20 20 04 28 02 08 08 52",
};

/** Une chaudière de papier derrière un relais réseau : elle parle le protocole 300 comme la vraie. */
async function fakeBoiler(opts: { memory?: Record<number, string>; silent?: boolean; writes?: "accept" | "refuse" | "ignore" } = {}) {
  const memory = new Map(Object.entries({ ...RELEVE, ...opts.memory }).map(([a, v]) => [Number(a), bytes(v)]));
  const stats = { connections: 0, reads: 0, syncs: 0, writesAttempted: 0 };
  /** Les écritures reçues, telles quelles : adresse et octets. */
  const written: Array<[number, string]> = [];
  const sockets = new Set<Socket>();
  let dropNext = false;
  let corruptNext = false;
  const server: Server = createServer((sock) => {
    stats.connections++;
    sockets.add(sock);
    let synced = false;
    let rx = Buffer.alloc(0);
    const enq = setInterval(() => !synced && !opts.silent && sock.writable && sock.write(Buffer.from([0x05])), 20);
    sock.on("close", () => (clearInterval(enq), sockets.delete(sock)));
    sock.on("error", () => {});
    sock.on("data", (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      while (rx.length) {
        if (rx[0] === 0x04) {
          synced = false;
          rx = rx.subarray(1);
        } else if (rx[0] === 0x16) {
          if (rx.length < 3) return;
          rx = rx.subarray(3);
          if (opts.silent) continue;
          synced = true;
          stats.syncs++;
          sock.write(Buffer.from([0x06]));
        } else if (rx[0] === 0x41) {
          if (rx.length < 2 || rx.length < rx[1]! + 3) return;
          const f = rx.subarray(0, rx[1]! + 3);
          rx = rx.subarray(f.length);
          if (f[3] !== 0x01) stats.writesAttempted++;
          if (!synced) continue; // au repos, elle n'écoute pas les demandes
          if (dropNext) {
            dropNext = false;
            synced = false; // elle retombe au repos sans prévenir
            continue;
          }
          const address = (f[4]! << 8) | f[5]!;
          const n = f[6]!;
          let body: Buffer;
          if (f[3] === 0x02) {
            // Écriture : acceptée, refusée, ou accusée sans être prise (pour éprouver la relecture).
            const payload = Buffer.from(f.subarray(7, 7 + n));
            written.push([address, payload.toString("hex").toUpperCase()]);
            const how = opts.writes ?? "accept";
            if (how === "accept") memory.set(address, payload);
            body = how === "refuse" ? Buffer.from([5, 0x03, 0x02, f[4]!, f[5]!, n]) : Buffer.from([6, 0x01, 0x02, f[4]!, f[5]!, n, 0x01]);
          } else {
            stats.reads++;
            const data = memory.get(address);
            body = data && data.length >= n ? Buffer.from([5 + n, 0x01, 0x01, f[4]!, f[5]!, n, ...data.subarray(0, n)]) : Buffer.from([5, 0x03, 0x01, f[4]!, f[5]!, n]);
          }
          let sum = body.reduce((s, x) => (s + x) & 0xff, 0);
          if (corruptNext) {
            corruptNext = false;
            sum ^= 0xff;
          }
          sock.write(Buffer.concat([Buffer.from([0x06, 0x41]), body, Buffer.from([sum])]));
        } else rx = rx.subarray(1);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    address: `127.0.0.1:${port}`,
    stats,
    written,
    memory,
    dropSession: () => (dropNext = true),
    corrupt: () => (corruptNext = true),
    kick: () => sockets.forEach((s) => s.destroy()),
    close: () => new Promise<void>((r) => (sockets.forEach((s) => s.destroy()), server.close(() => r()))),
  };
}

const until = async (test: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("attente dépassée");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("protocole Viessmann 300 : trames", () => {
  it("la demande de lecture est celle de la documentation", () => {
    expect(hex(readRequest(0x00f8, 2))).toBe("41 05 00 01 00 F8 02 00");
    expect(hex(readRequest(0x5525, 2))).toBe("41 05 00 01 55 25 02 82");
    expect(() => readRequest(0x10000, 2)).toThrow();
    expect(() => readRequest(0x0800, 0)).toThrow();
  });

  it("la réponse de la documentation se lit, en un ou plusieurs morceaux", () => {
    const whole = bytes("06 41 07 01 01 55 25 02 07 01 8D");
    const got = takeResponse(whole)!;
    expect(got.frame).toMatchObject({ type: 1, fn: 1, address: 0x5525 });
    expect(got.frame.data.readInt16LE(0) / 10).toBe(26.3);
    expect(got.rest.length).toBe(0);
    for (let cut = 0; cut < whole.length; cut++) expect(takeResponse(whole.subarray(0, cut))).toBeNull();
  });

  it("la demande d'écriture est celle de la documentation", () => {
    // Programme (2323) sur « chauffage et eau chaude » : 41 06 00 02 23 23 01 02, puis la somme.
    expect(hex(writeRequest(0x2323, Buffer.from([0x02])))).toBe("41 06 00 02 23 23 01 02 51");
    expect(hex(writeRequest(0x6300, Buffer.from([46])))).toBe("41 06 00 02 63 00 01 2E 9A");
    expect(() => writeRequest(0x6300, Buffer.alloc(0))).toThrow();
    // L'accusé de réception d'une écriture se lit comme une réponse.
    expect(takeResponse(bytes("06 41 06 01 02 23 23 01 01 51"))!.frame).toMatchObject({ type: 1, fn: 2, address: 0x2323 });
  });

  it("ignore l'écho de notre propre demande, refuse une somme de contrôle fausse", () => {
    const echo = Buffer.concat([readRequest(0x00f8, 2), bytes("06 41 07 01 01 00 F8 02 20 B8 DB")]);
    expect(hex(takeResponse(echo)!.frame.data)).toBe("20 B8");
    expect(() => takeResponse(bytes("06 41 07 01 01 00 F8 02 20 B8 DC"))).toThrow(P300Error);
  });
});

describe("chaudière Viessmann : décodage du relevé du 21", () => {
  it("chaque point donne la valeur attendue", () => {
    const values = Object.fromEntries(POINTS.map((p) => [p.key, p.decode(bytes(RELEVE[p.address]!))]));
    expect(values).toEqual({
      outsideTemp: 3.3, boilerTemp: 36.5, hotWaterTemp: 45, flueTemp: 31.6, flowTarget: 36.8,
      burnerPower: 11, pumpOn: true, pumpSpeed: 60, valve: "heating",
      burnerStarts: 34646, burnerHours: 24484.3,
      hotWaterTarget: 45, roomTarget: 23, roomTargetReduced: 21, boilerMode: 2, ecoMode: false, partyMode: false, curveSlope: 0.6, curveLevel: 0,
    });
    expect(activityOf(values)).toBe("heating");
    expect(activityOf({ ...values, valve: "hotWater" })).toBe("hotWater");
    // L'adresse 0842 reste à 1 brûleur éteint : c'est la puissance qui dit s'il brûle.
    expect(activityOf({ ...values, burnerOn: true, burnerPower: 0 })).toBe("circulating");
    expect(activityOf({ burnerOn: false, pumpOn: true })).toBe("circulating");
    expect(activityOf({ burnerOn: false, pumpOn: false })).toBe("idle");
  });

  it("températures négatives, horloge, défauts, famille", () => {
    expect(POINTS.find((p) => p.key === "outsideTemp")!.decode(bytes("E9 FF"))).toBe(-2.3);
    expect(POINTS.find((p) => p.key === "curveLevel")!.decode(bytes("FE"))).toBe(-2);
    expect(new Date(decodeClock(bytes(RELEVE[CLOCK.address]!))!).toString()).toContain("Dec 09 2026 18:04:53");
    expect(decodeClock(bytes("00 00 00 00 00 00 00 00"))).toBeNull();
    const fd = decodeFault(bytes(RELEVE[0x7507]!))!;
    expect(fd.code).toBe("FD");
    expect(new Date(fd.at!).toString()).toContain("Sep 24 2022 15:57:28");
    expect(decodeFault(bytes("00 00 00 00 00 00 00 00 00"))).toBeNull();
    expect(familyOf(bytes(RELEVE[0x00f8]!))).toMatchObject({ id: "20CB", known: true });
    expect(familyOf(bytes("20 98 00 00 00 00 00 00"))).toMatchObject({ id: "2098", known: false });
  });
});

describe("chaudière Viessmann : dialogue", () => {
  let boiler: Awaited<ReturnType<typeof fakeBoiler>> | undefined;
  let service: ViessmannService | undefined;
  afterEach(async () => {
    service?.stop();
    service = undefined;
    await boiler?.close();
    boiler = undefined;
  });
  const linkTo = (port: number, opts = {}) => {
    const sock = connect({ host: "127.0.0.1", port });
    sock.on("error", () => {});
    return { sock, link: new P300Link(sock, { syncTimeoutMs: 400, readTimeoutMs: 150, ...opts }) };
  };

  it("ouvre le dialogue, lit, signale une adresse inconnue sans casser la liaison", async () => {
    boiler = await fakeBoiler();
    const { sock, link } = linkTo(boiler.port);
    expect(hex(await link.read(0x00f8, 8))).toBe("20 CB 28 CB 00 00 01 0A");
    expect((await link.read(0x0800, 2)).readInt16LE(0)).toBe(33);
    await expect(link.read(0x0847, 1)).rejects.toMatchObject({ kind: "refused" });
    expect((await link.read(0x6300, 1))[0]).toBe(45);
    // Plusieurs demandes lancées ensemble passent une par une, dans l'ordre.
    const [a, b, c] = await Promise.all([link.read(0x0802, 2), link.read(0x0804, 2), link.read(0x2306, 1)]);
    expect([a.readInt16LE(0), b.readInt16LE(0), c[0]]).toEqual([365, 450, 23]);
    expect(boiler.stats.syncs).toBe(1);
    link.close();
    sock.destroy();
    expect(boiler.stats.writesAttempted).toBe(0);
  });

  it("le régulateur retombe au repos, ou une trame arrive abîmée : on rouvre et on relit", async () => {
    boiler = await fakeBoiler();
    const { sock, link } = linkTo(boiler.port);
    await link.read(0x0800, 2);
    boiler.dropSession();
    expect((await link.read(0x0802, 2)).readInt16LE(0)).toBe(365);
    expect(boiler.stats.syncs).toBe(2);
    boiler.corrupt();
    expect((await link.read(0x0804, 2)).readInt16LE(0)).toBe(450);
    sock.destroy();
  });

  it("pas de chaudière au bout du cordon : une erreur claire, pas d'attente sans fin", async () => {
    boiler = await fakeBoiler({ silent: true });
    const { sock, link } = linkTo(boiler.port);
    await expect(link.read(0x0800, 2)).rejects.toMatchObject({ kind: "sync" });
    sock.destroy();
    await expect(link.read(0x0800, 2)).rejects.toMatchObject({ kind: "closed" });
  });

  it("le service relève la chaudière, n'écrit que ce qui change, et se reconnecte", async () => {
    boiler = await fakeBoiler();
    const settings = new Map<string, unknown>();
    const records: Array<[string, string, unknown]> = [];
    const contacts: string[] = [];
    service = new ViessmannService({
      setting: (k, f) => (settings.has(k) ? (settings.get(k) as never) : f),
      setSetting: (k, v) => void settings.set(k, v),
      record: (id, key, value) => void records.push([id, key, value]),
      onFirstContact: (i) => void contacts.push(i.model),
      fastMs: 25, slowMs: 60_000, retryMs: 30, syncTimeoutMs: 400, readTimeoutMs: 150,
    });
    service.start();
    expect(service.state()).toMatchObject({ configured: false, connected: false });
    expect(() => service!.configure("pas une adresse !")).toThrow(/Adresse attendue/);
    service.configure(boiler.address);
    await until(() => service!.state().lastOk !== null);
    const s = service.state();
    expect(s).toMatchObject({ configured: true, connected: true, ident: "20 CB 28 CB 00 00 01 0A", known: true, activity: "heating", lastError: null });
    expect(s.values).toMatchObject({ outsideTemp: 3.3, hotWaterTemp: 45, hotWaterTarget: 45, burnerPower: 11, burnerOn: true, activity: "heating", burnerStarts: 34646, valve: "heating", nodeStatus: "Alive" });
    expect(s.faults.map((f) => f.code)).toEqual(["FD", "F1"]);
    expect(typeof s.clockDriftMin).toBe("number");
    expect(contacts).toEqual(["Vitodens (régulateur Vitotronic 200)"]);
    expect(records.every(([id]) => id === VIESSMANN_DEVICE)).toBe(true);
    expect(await service.probe(0x0808, 2)).toBe("3C 01");

    // Plusieurs relevés plus tard, rien n'a bougé : rien n'a été réécrit.
    const reads = boiler.stats.reads;
    const before = records.length;
    await until(() => boiler!.stats.reads >= reads + 30);
    expect(records.length).toBe(before);
    // Petit écart sous le seuil : ignoré. Vrai changement : écrit.
    boiler.memory.set(0x0802, bytes("6F 01")); // 36,7 °C, seuil 0,5
    boiler.memory.set(0x0804, bytes("D6 01")); // ballon à 47,0 °C
    boiler.memory.set(0x0a10, bytes("03")); // la vanne passe sur l'eau chaude
    // Le changement tombe au milieu d'un relevé : la vanne peut être relue avant le ballon. On attend donc
    // que les deux soient écrits, pas seulement que l'activité ait changé (course vue sur GitHub le 15/12).
    await until(() => service!.state().activity === "hotWater" && records.slice(before).some(([, key, value]) => key === "hotWaterTemp" && value === 47));
    const fresh = records.slice(before).map(([, key, value]) => [key, value]);
    expect(fresh).toContainEqual(["hotWaterTemp", 47]);
    expect(fresh).toContainEqual(["valve", "hotWater"]);
    expect(fresh).toContainEqual(["activity", "hotWater"]);
    expect(fresh.some(([key]) => key === "boilerTemp")).toBe(false);

    // Le relais coupe : la liaison est dite perdue, puis elle revient toute seule.
    boiler.kick();
    await until(() => records.some(([, key, value]) => key === "nodeStatus" && value === "Dead"));
    await until(() => service!.state().connected && boiler!.stats.connections >= 2);
    expect(contacts.length).toBe(1);

    // On retire l'adresse : plus aucune lecture.
    service.configure(null);
    expect(service.state()).toMatchObject({ configured: false, connected: false });
    await new Promise((r) => setTimeout(r, 60)); // une demande déjà partie a le droit d'arriver
    const quiet = boiler.stats.reads;
    await new Promise((r) => setTimeout(r, 120));
    expect(boiler.stats.reads).toBe(quiet);
    expect(boiler.stats.writesAttempted).toBe(0);
  });

  it("une adresse que le régulateur ne connaît pas n'est demandée qu'une fois", async () => {
    boiler = await fakeBoiler();
    boiler.memory.delete(0x0808);
    const settings = new Map<string, unknown>([["viessmann.address", boiler.address]]);
    service = new ViessmannService({ setting: (k, f) => (settings.has(k) ? (settings.get(k) as never) : f), setSetting: (k, v) => void settings.set(k, v), record: () => {}, fastMs: 20, slowMs: 60_000, syncTimeoutMs: 400, readTimeoutMs: 150 });
    service.start();
    await until(() => service!.state().lastOk !== null);
    const s = service.state();
    expect(s.values.flueTemp).toBeUndefined();
    expect(s.values.boilerTemp).toBe(36.5);
    expect(s.lastError).toBeNull();
  });

  const serviceFor = (b: Awaited<ReturnType<typeof fakeBoiler>>, clock?: () => number) => {
    const settings = new Map<string, unknown>([["viessmann.address", b.address]]);
    const records: Array<[string, unknown]> = [];
    const svc = new ViessmannService({ setting: (k, f) => (settings.has(k) ? (settings.get(k) as never) : f), setSetting: (k, v) => void settings.set(k, v), record: (_id, key, value) => void records.push([key, value]), now: clock, fastMs: 40, slowMs: 60_000, syncTimeoutMs: 400, readTimeoutMs: 150 });
    return { svc, records };
  };

  it("régler une consigne : écrite, relue dans la chaudière, puis seulement dite faite", async () => {
    boiler = await fakeBoiler();
    let t = 1_000_000;
    const { svc, records } = serviceFor(boiler, () => t);
    service = svc;
    await expect(svc.set("hotWaterTarget", 46)).rejects.toMatchObject({ status: 409 }); // pas encore reliée
    svc.start();
    await until(() => svc.state().lastOk !== null);
    expect(await svc.set("hotWaterTarget", 46)).toEqual({ key: "hotWaterTarget", value: 46, changed: true });
    expect(boiler.written).toEqual([[0x6300, "2E"]]);
    expect(svc.state().values.hotWaterTarget).toBe(46);
    expect(records).toContainEqual(["hotWaterTarget", 46]);
    // La même valeur une seconde fois : rien n'est écrit.
    expect(await svc.set("hotWaterTarget", 46)).toMatchObject({ changed: false });
    expect(boiler.written.length).toBe(1);
    // Coup sur coup : refusé, le temps de laisser souffler.
    await expect(svc.set("hotWaterTarget", 45)).rejects.toMatchObject({ status: 429 });
    t += 6_000;
    expect(await svc.set("hotWaterTarget", 45)).toMatchObject({ changed: true });
    expect(await svc.set("roomTarget", 21)).toMatchObject({ changed: true });
    expect(await svc.set("boilerMode", 1)).toMatchObject({ changed: true });
    expect(boiler.written).toEqual([[0x6300, "2E"], [0x6300, "2D"], [0x2306, "15"], [0x2323, "01"]]);
  });

  it("ne règle que ce qui est prévu, dans les bornes prévues", async () => {
    boiler = await fakeBoiler();
    const { svc } = serviceFor(boiler);
    service = svc;
    svc.start();
    await until(() => svc.state().lastOk !== null);
    for (const [key, value] of [["hotWaterTarget", 61], ["hotWaterTarget", 29], ["hotWaterTarget", 45.5], ["roomTarget", 31], ["roomTarget", 9], ["roomTargetReduced", 26], ["boilerMode", 3], ["boilerMode", -1], ["hotWaterTarget", "46"], ["hotWaterTarget", Number.NaN]] as const) {
      await expect(svc.set(key, value), `${key} = ${String(value)}`).rejects.toMatchObject({ status: 400 });
    }
    // Ce qui se lit ne se règle pas pour autant : courbe de chauffe, puissance, adresses d'installateur.
    for (const key of ["curveSlope", "curveLevel", "burnerPower", "flowTarget", "ecoMode", "inconnu", "__proto__"]) {
      await expect(svc.set(key, 1), key).rejects.toBeInstanceOf(SettingError);
    }
    expect(boiler.written).toEqual([]);
    // Les seules adresses qu'on écrit jamais.
    expect(SETTINGS.map((s) => s.address.toString(16))).toEqual(["6300", "2306", "2307", "2323"]);
  });

  it("garde-fou : pas plus de 40 changements par réglage et par jour", async () => {
    boiler = await fakeBoiler();
    let t = 5_000_000;
    const { svc } = serviceFor(boiler, () => t);
    service = svc;
    svc.start();
    await until(() => svc.state().lastOk !== null);
    for (let i = 0; i < 40; i++) {
      t += 10_000;
      await svc.set("roomTarget", i % 2 ? 23 : 22);
    }
    t += 10_000;
    await expect(svc.set("roomTarget", 20)).rejects.toMatchObject({ status: 429 });
    // Un autre réglage n'est pas touché par ce compteur, et le lendemain ça repart.
    expect(await svc.set("hotWaterTarget", 50)).toMatchObject({ changed: true });
    t += 86_400_000;
    expect(await svc.set("roomTarget", 20)).toMatchObject({ changed: true });
  });

  it("la chaudière refuse, ou accuse réception sans prendre le réglage : c'est dit, rien n'est affiché comme fait", async () => {
    boiler = await fakeBoiler({ writes: "refuse" });
    let { svc } = serviceFor(boiler);
    service = svc;
    svc.start();
    await until(() => svc.state().lastOk !== null);
    await expect(svc.set("boilerMode", 0)).rejects.toMatchObject({ status: 502, message: expect.stringContaining("refuse") });
    expect(svc.state().values.boilerMode).toBe(2);
    svc.stop();
    await boiler.close();

    boiler = await fakeBoiler({ writes: "ignore" });
    ({ svc } = serviceFor(boiler));
    service = svc;
    svc.start();
    await until(() => svc.state().lastOk !== null);
    await expect(svc.set("hotWaterTarget", 50)).rejects.toMatchObject({ status: 502, message: expect.stringContaining("n'a pas pris") });
    expect(svc.state().values.hotWaterTarget).toBe(45);
  });

  it("adresse du relais : avec ou sans port", () => {
    expect(parseAddress("192.168.0.50")).toEqual({ host: "192.168.0.50", port: 3002 });
    expect(parseAddress(" tcp://chaudiere.local:4000 ")).toEqual({ host: "chaudiere.local", port: 4000 });
    expect(() => parseAddress("192.168.0.50:99999")).toThrow();
  });
});
