import Fastify from "fastify";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PhotoService, sniff } from "../src/photos/photos.js";
import { registerPhotoRoutes } from "../src/photos/routes.js";
import { Store } from "../src/store/db.js";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50, 1)]);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "neohome-photos-"));
  const photos = new PhotoService(new Store(":memory:"), dir, () => 1000);
  const app = Fastify();
  app.addHook("onRequest", async (req) => {
    (req as { user?: unknown }).user = { id: "u1", name: "Alex" };
  });
  registerPhotoRoutes(app, photos);
  return { app, photos, dir };
}

describe("photos du diaporama", () => {
  it("reconnaît le format aux premiers octets", () => {
    expect(sniff(JPEG)).toBe("jpg");
    expect(sniff(PNG)).toBe("png");
    expect(sniff(Buffer.from("RIFF0000WEBPVP8 "))).toBe("webp");
    expect(sniff(Buffer.from("<html>"))).toBeNull();
  });

  it("envoi, liste, image, suppression", async () => {
    const { app, dir } = setup();
    const up = await app.inject({ method: "POST", url: "/api/photos", payload: JPEG, headers: { "content-type": "image/jpeg" } });
    expect(up.statusCode).toBe(201);
    const { id, by } = up.json();
    expect(by).toBe("Alex");
    expect(readdirSync(dir)).toEqual([`${id}.jpg`]);

    const list = (await app.inject({ method: "GET", url: "/api/photos" })).json();
    expect(list.photos).toHaveLength(1);
    expect(list.settings).toEqual({ enabled: true, interval: 20, shuffle: true });

    const img = await app.inject({ method: "GET", url: `/api/photos/${id}` });
    expect(img.headers["content-type"]).toBe("image/jpeg");
    expect(img.rawPayload.equals(JPEG)).toBe(true);

    expect((await app.inject({ method: "DELETE", url: `/api/photos/${id}` })).statusCode).toBe(200);
    expect(readdirSync(dir)).toEqual([]);
    expect((await app.inject({ method: "GET", url: `/api/photos/${id}` })).statusCode).toBe(404);
    await app.close();
  });

  it("refuse ce qui n'est pas une image, même annoncé comme tel", async () => {
    const { app } = setup();
    const r = await app.inject({ method: "POST", url: "/api/photos", payload: Buffer.from("<script>"), headers: { "content-type": "image/png" } });
    expect(r.statusCode).toBe(415);
    const json = await app.inject({ method: "POST", url: "/api/photos", payload: { a: 1 } });
    expect(json.statusCode).toBe(415);
    await app.close();
  });

  it("réglages du diaporama bornés", async () => {
    const { app, photos } = setup();
    const r = await app.inject({ method: "PUT", url: "/api/photos/settings", payload: { interval: 45, shuffle: false } });
    expect(r.json()).toEqual({ enabled: true, interval: 45, shuffle: false });
    expect((await app.inject({ method: "PUT", url: "/api/photos/settings", payload: { interval: 1 } })).statusCode).toBe(400);
    expect(photos.setSettings({ interval: 9999 }).interval).toBe(600);
    await app.close();
  });

  it("refuse un identifiant qui sortirait du dossier", () => {
    const { photos } = setup();
    expect(photos.get("../../etc/passwd")).toBeNull();
    expect(photos.remove("../x")).toBe(false);
  });
});
