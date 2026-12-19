import { z } from "zod";
import type { Device } from "./devices.js";
import type { DeviceRepo } from "./registry/repo.js";
import type { Store } from "./store/db.js";

/**
 * Caméras, première étape : une image fixe rafraîchie (instantané JPEG), relayée par NeoHome.
 * Le navigateur ne parle jamais à la caméra : identifiants et adresse restent sur le Pi, et ça
 * marche aussi à distance. Exemples d'adresses d'instantané :
 *   Reolink : http://IP/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=neohome&user=USER&password=MDP
 *   Webcam Pi (motion / mjpg-streamer) : http://IP:8080/?action=snapshot
 *   go2rtc : http://IP:1984/api/frame.jpeg?src=NOM
 * La vidéo en direct (go2rtc, WebRTC) viendra ensuite.
 */

export const CameraInput = z.object({
  name: z.string().trim().min(1).max(60),
  room: z.string().min(1),
  snapshotUrl: z.string().url().refine((u) => /^https?:\/\//.test(u), "Adresse http(s) attendue"),
  user: z.string().max(100).default(""),
  password: z.string().max(200).default(""),
});
export type CameraInput = z.infer<typeof CameraInput>;
type CameraDef = CameraInput & { id: string };

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(k: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }>;

export class CameraService {
  private cache = new Map<string, { at: number; body: Buffer; type: string }>();

  constructor(
    private readonly store: Store,
    private readonly repo: DeviceRepo,
    private readonly fetcher: Fetch = (url, init) => fetch(url, init),
    private readonly now: () => number = () => Date.now(),
  ) {}

  private defs(): CameraDef[] {
    return this.store.setting<CameraDef[]>("camera.defs", []).filter((d) => this.repo.get(d.id));
  }
  list() {
    return this.defs().map(({ password, snapshotUrl, ...d }) => ({ ...d, host: new URL(snapshotUrl).host, hasPassword: Boolean(password) }));
  }

  add(input: unknown): Device {
    const c = CameraInput.parse(input);
    const device = this.repo.add({ name: c.name, kind: "camera", room: c.room, integration: "camera", externalId: null, model: `Caméra ${new URL(c.snapshotUrl).host}` });
    this.store.setSetting("camera.defs", [...this.defs(), { ...c, id: device.id }]);
    return device;
  }

  remove(id: string) {
    this.store.setSetting("camera.defs", this.defs().filter((d) => d.id !== id));
    this.repo.remove(id);
  }

  /** Dernière image (gardée 3 s pour ne pas surcharger la caméra si plusieurs écrans regardent). */
  async snapshot(id: string): Promise<{ body: Buffer; type: string; at: number }> {
    const d = this.defs().find((x) => x.id === id);
    if (!d) throw Object.assign(new Error("Caméra inconnue"), { status: 404 });
    const hit = this.cache.get(id);
    if (hit && this.now() - hit.at < 3000) return hit;
    const headers: Record<string, string> = {};
    if (d.user) headers.authorization = `Basic ${Buffer.from(`${d.user}:${d.password}`).toString("base64")}`;
    let r;
    try {
      r = await this.fetcher(d.snapshotUrl, { headers, signal: AbortSignal.timeout(8000) });
    } catch (err) {
      throw Object.assign(new Error(`La caméra ne répond pas (${(err as Error).message})`), { status: 504 });
    }
    if (!r.ok) throw Object.assign(new Error(r.status === 401 ? "La caméra refuse l'identifiant ou le mot de passe" : `La caméra répond une erreur ${r.status}`), { status: 502 });
    const type = r.headers.get("content-type") ?? "image/jpeg";
    if (!/^image\//.test(type)) throw Object.assign(new Error("L'adresse ne renvoie pas une image (vérifie l'adresse d'instantané)"), { status: 502 });
    const out = { at: this.now(), body: Buffer.from(await r.arrayBuffer()), type };
    this.cache.set(id, out);
    return out;
  }
}
