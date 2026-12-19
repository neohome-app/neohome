import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { AddError, type AddService } from "../add/service.js";
import type { Catalog } from "../catalog/catalog.js";
import { CATALOG_TYPES } from "../catalog/classify.js";
import { DeviceKind } from "../devices.js";
import type { WifiManager } from "../wifi/manager.js";
import type { ZwaveNetwork } from "../zwave/zjs/network.js";

/**
 * Catalogue du matériel compatible (lecture, pour tout le monde sauf les invités) et
 * « Ajouter un appareil » (administrateur) : une recherche sur toutes les radios, une liste
 * d'appareils trouvés, et le rangement dans une pièce.
 */
export function registerAddApi(app: FastifyInstance, deps: { add: AddService; catalog: Catalog; zwave?: ZwaveNetwork; wifi?: WifiManager }) {
  const { add, catalog } = deps;
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "Données invalides" });
    const e = err as Error & { status?: number };
    return reply.code(typeof e.status === "number" ? e.status : 502).send({ error: e.message });
  };

  /* ---------- Catalogue ---------- */

  app.get("/api/catalog", async (req, reply) => {
    try {
      const q = z
        .object({
          q: z.string().max(80).optional(),
          brand: z.string().max(80).optional(),
          type: z.enum(CATALOG_TYPES).optional(),
          protocol: z.enum(["zwave", "zigbee"]).optional(),
          verified: z.enum(["0", "1"]).optional(),
          offset: z.coerce.number().int().min(0).max(20_000).optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        })
        .parse(req.query);
      return { ...catalog.search({ ...q, verified: q.verified === "1" }), generatedAt: catalog.generatedAt, sources: catalog.sources };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/api/catalog/facets", async () => catalog.facets());

  app.get<{ Querystring: { id?: string } }>("/api/catalog/item", async (req, reply) => {
    const item = catalog.get(String(req.query.id ?? ""));
    if (!item) return reply.code(404).send({ error: "Fiche inconnue" });
    return item;
  });

  /* ---------- Ajouter un appareil ---------- */

  app.get("/api/add", async () => add.state());

  app.post("/api/add/start", async (req, reply) => {
    try {
      // `zigbeeNetwork` : la clé Zigbee à écouter quand la maison en a plusieurs ; sans lui, toutes.
      const b = z.object({ protocol: z.enum(["zwave", "zigbee", "wifi"]).optional(), zigbeeNetwork: z.string().min(1).max(60).optional() }).parse(req.body ?? {});
      return await add.start(b.protocol, b.zigbeeNetwork);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/add/stop", async (_req, reply) => {
    try {
      return await add.stop();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/add/matter", async (req, reply) => {
    try {
      return add.matterCode(z.object({ code: z.string().trim().min(10).max(200) }).parse(req.body).code);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/add/pin", async (req, reply) => {
    try {
      return add.pin(z.object({ pin: z.string().trim().regex(/^\d{5}$/, "5 chiffres") }).parse(req.body).pin);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Rejoue une route d'ajout existante avec la session de la personne (une seule mise en œuvre par protocole). */
  const forward = async (req: FastifyRequest, url: string, payload: unknown) => {
    const { "content-length": _l, "transfer-encoding": _t, ...headers } = req.headers;
    const res = await app.inject({ method: "POST", url, payload: payload as object, headers: { ...headers, "content-type": "application/json" } });
    let body: unknown = null;
    try {
      body = res.json();
    } catch {
      /* réponse vide */
    }
    return { status: res.statusCode, body };
  };

  /** Range un appareil trouvé dans une pièce : il rejoint la maison. */
  app.post("/api/add/adopt", async (req, reply) => {
    try {
      const b = z
        .object({ ref: z.string().regex(/^(zwave|zigbee|wifi|matter):.{1,100}$/), name: z.string().trim().min(1).max(80), room: z.string().min(1), kind: DeviceKind.optional() })
        .parse(req.body);
      const [protocol, ...rest] = b.ref.split(":");
      const id = rest.join(":");
      const base = { name: b.name, room: b.room, kind: b.kind };
      let out: { status: number; body: unknown };
      if (protocol === "zwave") {
        if (!deps.zwave) throw new AddError("Pas de clé Z-Wave", 409);
        const node = Number(id);
        // On garde ce que NeoHome propose par défaut pour ce modèle ; le détail se règle ensuite sur la fiche.
        const enabled = deps.zwave.preview(node).entities.filter((e) => e.enabled).map((e) => e.key);
        out = await forward(req, `/api/zwave/nodes/${node}/adopt`, { ...base, enabled });
      } else if (protocol === "zigbee") {
        out = await forward(req, `/api/zigbee/devices/${encodeURIComponent(id)}/adopt`, base);
      } else if (protocol === "matter") {
        out = await forward(req, `/api/matter/nodes/${encodeURIComponent(id)}/adopt`, base);
      } else {
        if (!deps.wifi) throw new AddError("Le Wi-Fi local est désactivé", 409);
        let wifiId = id;
        if (!deps.wifi.config(id)) {
          const seen = deps.wifi.state().discovered.find((d) => d.id === id);
          if (!seen) throw new AddError("Cet appareil n'est plus visible : relance la recherche.", 404);
          const added = await forward(req, "/api/wifi/add", { host: seen.host });
          if (added.status >= 400) {
            const message = (added.body as { error?: string } | null)?.error ?? "L'appareil n'a pas répondu";
            throw new AddError(/mot de passe|password|401|autoris/i.test(message) ? "Cet appareil est protégé par un mot de passe : ajoute-le depuis Réseau (avancé)." : message, added.status);
          }
          wifiId = (added.body as { id?: string } | null)?.id ?? id;
        }
        out = await forward(req, `/api/wifi/devices/${encodeURIComponent(wifiId)}/adopt`, base);
      }
      return reply.code(out.status).send(out.body ?? {});
    } catch (err) {
      return fail(reply, err);
    }
  });
}
