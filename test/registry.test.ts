import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRegistry } from "../src/devices.js";
import { openHome } from "../src/home.js";
import { buildServer } from "../src/http/server.js";
import { Ingest } from "../src/ingest.js";
import { integrationCatalog } from "../src/integrations/catalog.js";
import { slugify } from "../src/registry/repo.js";
import { Store } from "../src/store/db.js";

function setup() {
  const store = new Store(":memory:");
  const home = openHome(parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")), store);
  const ingest = new Ingest(store, "zwave", home.devices);
  home.repo.on("changed", () => ingest.setDevices(home.devices));
  const app = buildServer({
    registry: home,
    store,
    ingest,
    mqttConnected: () => true,
    writeEnabled: false,
    logLevel: "silent",
    repo: home.repo,
    integrations: { zwaveMode: "zwave-js-ui", weatherEnabled: true },
  });
  return { store, home, ingest, app };
}

const json = (body: unknown) => ({ payload: JSON.stringify(body), headers: { "content-type": "application/json" } });

describe("registre en base", () => {
  it("importe le YAML au premier démarrage, avec des pièces lisibles", () => {
    const { home } = setup();
    expect(home.devices).toHaveLength(10);
    expect(home.devices.find((d) => d.id === "trv-chambre-lucas")).toMatchObject({ integration: "zwave", externalId: "15", nodeId: 15 });
    const rooms = home.repo.rooms();
    expect(rooms.find((r) => r.id === "chambre-rdc")?.name).toBe("Chambre RDC");
    expect(rooms.find((r) => r.id === "entree")?.name).toBe("Entrée");
  });

  it("ne réimporte pas si la base contient déjà des appareils", () => {
    const store = new Store(":memory:");
    const yaml = parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8"));
    const home = openHome(yaml, store);
    home.repo.remove("controller");
    const again = openHome(yaml, store);
    expect(again.devices.find((d) => d.id === "controller")).toBeUndefined();
  });

  it("fabrique des identifiants propres", () => {
    expect(slugify("Détecteur fuite — Cave n°2")).toBe("detecteur-fuite-cave-n-2");
  });
});

describe("API registre", () => {
  it("ajoute un nœud Z-Wave, puis le renomme, le déplace et le retire", async () => {
    const { app, home, ingest, store } = setup();
    const room = (await app.inject({ method: "POST", url: "/api/rooms", ...json({ name: "Cave", floor: "Sous-sol" }) })).json();
    expect(room).toMatchObject({ id: "cave", name: "Cave" });

    const created = await app.inject({ method: "POST", url: "/api/devices", ...json({ name: "Détecteur de fuite", kind: "leak", room: "cave", integration: "zwave", externalId: "21" }) });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ id: "detecteur-de-fuite", nodeId: 21 });

    // Le nouveau nœud est reconnu par l'ingestion MQTT.
    ingest.handle("zwave/21/128/0/level", '{"time":5,"value":90}', false);
    expect(store.readingsFor("detecteur-de-fuite").find((r) => r.key === "battery")?.value).toBe(90);

    const dup = await app.inject({ method: "POST", url: "/api/devices", ...json({ name: "Autre", kind: "leak", room: "cave", integration: "zwave", externalId: "21" }) });
    expect(dup.statusCode).toBe(409);

    const patched = await app.inject({ method: "PATCH", url: "/api/devices/detecteur-de-fuite", ...json({ name: "Fuite chaudière", room: "technique" }) });
    expect(patched.json()).toMatchObject({ name: "Fuite chaudière", room: "technique" });

    expect((await app.inject({ method: "DELETE", url: "/api/rooms/technique" })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: "/api/devices/detecteur-de-fuite" })).statusCode).toBe(204);
    expect(home.devices.find((d) => d.id === "detecteur-de-fuite")).toBeUndefined();
    // L'historique reste.
    expect(store.historyPoints("detecteur-de-fuite", "battery", 0)).toHaveLength(1);
    // Une fois retiré, le même nœud peut être redéclaré.
    expect((await app.inject({ method: "POST", url: "/api/devices", ...json({ name: "Fuite", kind: "leak", room: "cave", integration: "zwave", externalId: "21" }) })).statusCode).toBe(201);
    await app.close();
  });

  it("refuse ce qui n'est pas encore possible ou pas valide", async () => {
    const { app } = setup();
    const zigbee = await app.inject({ method: "POST", url: "/api/devices", ...json({ name: "Capteur", kind: "sensor", room: "salon", integration: "zigbee", externalId: "0x00158d0001" }) });
    expect(zigbee.statusCode).toBe(409);
    const badNode = await app.inject({ method: "POST", url: "/api/devices", ...json({ name: "X", kind: "plug", room: "salon", integration: "zwave", externalId: "999" }) });
    expect(badNode.statusCode).toBe(400);
    const badRoom = await app.inject({ method: "POST", url: "/api/devices", ...json({ name: "X", kind: "plug", room: "grenier", integration: "zwave", externalId: "30" }) });
    expect(badRoom.statusCode).toBe(404);
    const badKind = await app.inject({ method: "POST", url: "/api/devices", ...json({ name: "X", kind: "toaster", room: "salon", integration: "zwave", externalId: "30" }) });
    expect(badKind.statusCode).toBe(400);
    await app.close();
  });

  it("refuse les modifications venant d'une autre origine", async () => {
    const { app } = setup();
    const r = await app.inject({ method: "PATCH", url: "/api/devices/trv-salon", payload: JSON.stringify({ name: "Piège" }), headers: { "content-type": "application/json", origin: "https://evil.example", host: "chalet.exemple.fr" } });
    expect(r.statusCode).toBe(403);
    const ok = await app.inject({ method: "PATCH", url: "/api/devices/trv-salon", payload: JSON.stringify({ name: "Salon" }), headers: { "content-type": "application/json", origin: "https://chalet.exemple.fr", host: "chalet.exemple.fr" } });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it("liste les intégrations avec leur état réel, et exporte le registre", async () => {
    const { app } = setup();
    const list = (await app.inject("/api/integrations")).json() as Array<{ id: string; status: string; devices: number }>;
    expect(list.find((i) => i.id === "zwave")).toMatchObject({ status: "active", devices: 10 });
    expect(list.find((i) => i.id === "zigbee")?.status).toBe("needs-hardware");
    expect(list.find((i) => i.id === "weather")?.status).toBe("active");
    const yaml = (await app.inject("/api/registry/export")).body;
    expect(yaml).toContain("trv-chambre-lea");
    expect(yaml).toContain("Chambre RDC");
    await app.close();
  });
});

describe("niveaux de la maison", () => {
  it("reprend les étages déjà saisis sur les pièces, dans l'ordre des pièces", async () => {
    const { app, home } = setup();
    home.repo.addRoom("Cave", "Sous-sol");
    home.repo.addRoom("Grenier", "Combles");
    home.repo.addRoom("Cellier", "Sous-sol");
    const names = home.repo.floors().map((f) => f.name);
    expect(names.indexOf("Sous-sol")).toBeLessThan(names.indexOf("Combles"));
    expect(home.repo.floors().find((f) => f.name === "Sous-sol")?.rooms).toBe(2);
    expect(((await app.inject("/api/floors")).json() as Array<{ name: string }>).map((f) => f.name)).toEqual(names);
    await app.close();
  });

  it("crée, renomme et supprime un niveau ; un niveau habité ne se supprime pas", async () => {
    const { app, home } = setup();
    expect((await app.inject({ method: "POST", url: "/api/floors", ...json({ name: "  17e étage " }) })).json()).toMatchObject({ name: "17e étage", rooms: 0 });
    expect((await app.inject({ method: "POST", url: "/api/floors", ...json({ name: "17E ÉTAGE" }) })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/floors", ...json({ name: " " }) })).statusCode).toBe(400);

    const room = (await app.inject({ method: "POST", url: "/api/rooms", ...json({ name: "Terrasse", floor: "17e étage" }) })).json();
    expect((await app.inject({ method: "DELETE", url: `/api/floors/${encodeURIComponent("17e étage")}` })).statusCode).toBe(409);

    // Renommer : les pièces suivent.
    const renamed = await app.inject({ method: "PATCH", url: `/api/floors/${encodeURIComponent("17e étage")}`, ...json({ name: "Toit" }) });
    expect(renamed.statusCode).toBe(200);
    expect(home.repo.rooms().find((r) => r.id === room.id)?.floor).toBe("Toit");
    expect(home.repo.floors().some((f) => f.name === "17e étage")).toBe(false);

    // La pièce change de niveau (ou n'en a plus) : le niveau vide peut partir.
    await app.inject({ method: "PATCH", url: `/api/rooms/${room.id}`, ...json({ floor: "" }) });
    expect(home.repo.rooms().find((r) => r.id === room.id)?.floor).toBeNull();
    expect((await app.inject({ method: "DELETE", url: "/api/floors/Toit" })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: "/api/floors/Toit" })).statusCode).toBe(404);
    await app.close();
  });

  it("range les niveaux et les pièces dans l'ordre demandé, le reste à la suite", async () => {
    const { app, home } = setup();
    for (const f of ["Sous-sol", "Rez-de-chaussée", "Étage"]) home.repo.addFloor(f);
    const before = home.repo.rooms().map((r) => r.id);
    const [a, b] = before;
    const res = await app.inject({ method: "PUT", url: "/api/layout", ...json({ floors: ["Étage", "Sous-sol"], rooms: [b, a] }) });
    expect(res.statusCode).toBe(200);
    const after = home.repo.floors().map((f) => f.name);
    expect(after.slice(0, 2)).toEqual(["Étage", "Sous-sol"]);
    expect(after).toContain("Rez-de-chaussée");
    expect(home.repo.rooms().map((r) => r.id)).toEqual([b, a, ...before.slice(2)]);
    // Un nom inconnu ne casse rien.
    expect((await app.inject({ method: "PUT", url: "/api/layout", ...json({ floors: ["Nulle part"] }) })).statusCode).toBe(200);
    expect(home.repo.floors().map((f) => f.name)).toEqual(after);
    await app.close();
  });
});

describe("ordre des cartes d'une pièce", () => {
  it("range les appareils cités sans toucher à l'ordre de l'accueil", async () => {
    const { app, home, store } = setup();
    const ids = home.devices.filter((d) => d.room === "technique").map((d) => d.id);
    expect(ids.length).toBeGreaterThan(1);
    expect(home.devices.every((d) => d.sort === undefined)).toBe(true);
    const wanted = [...ids].reverse();
    expect((await app.inject({ method: "PUT", url: "/api/layout", ...json({ devices: wanted }) })).statusCode).toBe(200);
    expect(wanted.map((id) => home.repo.get(id)?.sort)).toEqual(wanted.map((_, i) => i));
    // Ranger des cartes ne fait pas basculer l'accueil dans l'ordre « rangé à la main ».
    expect(store.setting<boolean>("layout.custom", false)).toBe(false);
    await app.inject({ method: "PUT", url: "/api/layout", ...json({ rooms: [] }) });
    expect(store.setting<boolean>("layout.custom", false)).toBe(true);
    await app.close();
  });
});

describe("catalogue", () => {
  it("par MQTT, l'inclusion Z-Wave attend l'administration ; en direct, elle est ouverte", () => {
    const before = integrationCatalog({ devices: [], zwaveMode: "zwave-js-ui", weatherEnabled: true }).find((i) => i.id === "zwave")!;
    const after = integrationCatalog({ devices: [], zwaveMode: "zwave-js", weatherEnabled: true }).find((i) => i.id === "zwave")!;
    expect(before.addMethods.find((m) => m.id === "pairing")?.available).toBe(false);
    expect(after.addMethods.find((m) => m.id === "smartstart")?.available).toBe(true);
  });
});
