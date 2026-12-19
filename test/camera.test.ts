import { describe, expect, it } from "vitest";
import { CameraService } from "../src/camera.js";
import { DeviceRepo } from "../src/registry/repo.js";
import { Store } from "../src/store/db.js";

describe("caméras", () => {
  it("relaie l'instantané avec les identifiants, sans les exposer, et garde 3 s en cache", async () => {
    const store = new Store(":memory:");
    const repo = new DeviceRepo(store.db);
    const room = repo.addRoom("Entrée").id;
    let t = 1000;
    const calls: Array<{ url: string; auth?: string }> = [];
    const cams = new CameraService(store, repo, async (url, init) => {
      calls.push({ url, auth: init.headers.authorization });
      return { ok: true, status: 200, headers: { get: () => "image/jpeg" }, arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff]).buffer };
    }, () => t);
    const d = cams.add({ name: "Portail", room, snapshotUrl: "http://192.168.1.50/cgi-bin/api.cgi?cmd=Snap&channel=0", user: "admin", password: "secret" });
    expect(cams.list()[0]).toMatchObject({ name: "Portail", host: "192.168.1.50", hasPassword: true });
    expect(JSON.stringify(cams.list())).not.toContain("secret");
    const s = await cams.snapshot(d.id);
    expect(s.body[0]).toBe(0xff);
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from("admin:secret").toString("base64")}`);
    t += 1000;
    await cams.snapshot(d.id);
    expect(calls).toHaveLength(1);
    t += 3000;
    await cams.snapshot(d.id);
    expect(calls).toHaveLength(2);
    await expect(cams.snapshot("inconnue")).rejects.toThrow(/inconnue/);
  });
});
