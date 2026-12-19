import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Batterie Zendure simulée (API locale zenSDK), pour les tests et la démo sans matériel.
 * Répond à GET /properties/report et POST /properties/write comme un SolarFlow 800 Pro à deux modules.
 * Limite de réception de 512 octets, comme l'appareil.
 */
export interface ZendureSim {
  url: string;
  host: string;
  /** Propriétés courantes (modifiables par les tests). */
  properties: Record<string, number>;
  packs: Array<Record<string, number | string>>;
  /** Corps reçus par /properties/write. */
  writes: unknown[];
  close(): Promise<void>;
}

export async function startZendureSimulator(opts: { sn?: string; port?: number; now?: () => number } = {}): Promise<ZendureSim> {
  const sn = opts.sn ?? "WOB1NHMAMSIM001";
  const now = opts.now ?? (() => Date.now());
  const properties: Record<string, number> = {
    packInputPower: 0,
    outputPackPower: 300,
    outputHomePower: 400,
    packState: 1,
    packNum: 2,
    electricLevel: 55,
    gridInputPower: 0,
    solarInputPower: 700,
    solarPower1: 350,
    solarPower2: 350,
    acMode: 2,
    inputLimit: 800,
    outputLimit: 400,
    socSet: 1000,
    minSoc: 100,
    smartMode: 1,
    inverseMaxPower: 800,
  };
  const packs: Array<Record<string, number | string>> = [
    { sn: `${sn}-P1`, packType: 300, socLevel: 54, state: 1, power: 150, maxTemp: 2951, batcur: 30 },
    { sn: `${sn}-P2`, packType: 300, socLevel: 56, state: 1, power: 150, maxTemp: 2958, batcur: 30 },
  ];
  const writes: unknown[] = [];
  let messageId = 0;

  const server: Server = createServer((req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/properties/report") {
      return send(200, { timestamp: Math.floor(now() / 1000), messageId: ++messageId, sn, version: 2, product: "solarFlow800Pro", properties: { ...properties, ts: Math.floor(now() / 1000) }, packData: packs });
    }
    if (req.method === "POST" && req.url === "/properties/write") {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        if (Buffer.byteLength(body) > 512) return send(413, { code: 413 });
        try {
          const b = JSON.parse(body) as { sn?: string; properties?: Record<string, number> };
          if (b.sn !== sn || !b.properties) return send(400, { code: 400 });
          writes.push(b);
          for (const [k, v] of Object.entries(b.properties)) if (typeof v === "number") properties[k] = v;
          send(200, { code: 200, sn, timestamp: Math.floor(now() / 1000) });
        } catch {
          send(400, { code: 400 });
        }
      });
      return;
    }
    send(404, { code: 404 });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    properties,
    packs,
    writes,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
