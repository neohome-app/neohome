import { createHmac, randomBytes } from "node:crypto";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { CMD, ecbDecrypt, ecbEncrypt, pack55aa, pack6699, sessionKey, splitFrames, tuyaKey, unpack55aa, unpack6699, type Dps, type TuyaVersion } from "../../src/wifi/tuya.js";

/**
 * Faux appareil Tuya, écrit d'après la description du protocole (tinytuya, PROTOCOL.md) : il
 * tient le rôle de l'appareil pour les trois versions. Il partage les primitives de trame avec
 * le connecteur : ces tests vérifient la logique des échanges, pas la conformité à un vrai
 * appareil, qui se vérifie sur du matériel.
 */
export function fakeTuyaDevice(version: TuyaVersion, dps: Dps, opts: { key: string; id: string }) {
  const ID = opts.id;
  const local = tuyaKey(opts.key);
  const seen: Array<{ cmd: number; json: unknown }> = [];
  const sockets = new Set<Socket>();
  let push: ((d: Dps) => void) | null = null;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    let key = local;
    let buffer: Buffer = Buffer.alloc(0);
    let seq = 100;
    let clientNonce: Buffer = Buffer.alloc(0);
    const deviceNonce = randomBytes(16);
    const hmac = (k: Buffer, d: Buffer) => createHmac("sha256", k).update(d).digest();
    const reply = (cmd: number, payload: Buffer, raw = false) => {
      const tag = Buffer.concat([Buffer.from(version, "latin1"), Buffer.alloc(12)]);
      if (version === "3.5") return socket.write(pack6699({ seq: seq++, cmd, retcode: 0, payload: raw || !payload.length ? payload : Buffer.concat([tag, payload]) }, key));
      if (version === "3.4") return socket.write(pack55aa({ seq: seq++, cmd, retcode: 0, payload: raw ? payload : payload.length ? ecbEncrypt(key, Buffer.concat([tag, payload])) : payload }, key));
      // 3.3 : la réponse à une lecture est chiffrée sans en-tête ; un état poussé porte l'en-tête en clair.
      const enc = payload.length ? ecbEncrypt(key, payload) : payload;
      return socket.write(pack55aa({ seq: seq++, cmd, retcode: 0, payload: cmd === CMD.STATUS ? Buffer.concat([tag, enc]) : enc }));
    };
    push = (d) => {
      Object.assign(dps, d);
      reply(CMD.STATUS, Buffer.from(JSON.stringify(version === "3.3" ? { devId: ID, dps: d } : { protocol: 4, t: 1, data: { dps: d } })));
    };
    socket.on("data", (chunk) => {
      try {
        onData(chunk);
      } catch {
        socket.destroy(); // mauvaise clé : un vrai appareil coupe
      }
    });
    const onData = (chunk: Buffer) => {
      const { frames, rest } = splitFrames(Buffer.concat([buffer, chunk]));
      buffer = Buffer.from(rest);
      for (const raw of frames) {
        const cmd = raw.readUInt32BE(version === "3.5" ? 10 : 8);
        if (cmd === CMD.SESS_KEY_NEG_START) {
          const f = version === "3.5" ? unpack6699(raw, local, { retcode: false }) : unpack55aa(raw, { hmacKey: local, retcode: false });
          clientNonce = version === "3.4" ? ecbDecrypt(local, f.payload) : f.payload;
          const body = Buffer.concat([deviceNonce, hmac(local, clientNonce)]);
          reply(CMD.SESS_KEY_NEG_RESP, version === "3.4" ? ecbEncrypt(local, body) : body, true);
          continue;
        }
        if (cmd === CMD.SESS_KEY_NEG_FINISH) {
          const f = version === "3.5" ? unpack6699(raw, local, { retcode: false }) : unpack55aa(raw, { hmacKey: local, retcode: false });
          const proof = version === "3.4" ? ecbDecrypt(local, f.payload) : f.payload;
          if (!proof.equals(hmac(local, deviceNonce))) return void socket.destroy();
          key = sessionKey(version, local, clientNonce, deviceNonce);
          continue;
        }
        // Message ordinaire : même mise en forme que dans le sens NeoHome → appareil, sans code retour.
        let payload: Buffer;
        try {
          if (version === "3.5") payload = unpack6699(raw, key, { retcode: false }).payload;
          else if (version === "3.4") payload = ecbDecrypt(key, unpack55aa(raw, { hmacKey: key, retcode: false }).payload);
          else {
            const p = unpack55aa(raw, { retcode: false }).payload;
            payload = ecbDecrypt(key, p.subarray(0, 3).toString("latin1") === "3.3" ? p.subarray(15) : p);
          }
        } catch {
          return void socket.destroy(); // mauvaise clé : un vrai appareil coupe
        }
        if (payload.subarray(0, 3).toString("latin1") === version) payload = payload.subarray(15);
        const json = JSON.parse(payload.toString("utf8") || "{}") as { dps?: Dps; data?: { dps?: Dps } };
        seen.push({ cmd, json });
        if (cmd === CMD.HEART_BEAT) reply(CMD.HEART_BEAT, Buffer.alloc(0));
        else if (cmd === CMD.DP_QUERY || cmd === CMD.DP_QUERY_NEW) reply(cmd, Buffer.from(JSON.stringify({ devId: ID, dps })));
        else if (cmd === CMD.CONTROL || cmd === CMD.CONTROL_NEW) {
          const wanted = json.dps ?? json.data?.dps ?? {};
          reply(cmd, Buffer.alloc(0));
          push?.(wanted);
        }
      }
    };
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  });
  return {
    seen,
    dps,
    push: (d: Dps) => push?.(d),
    listen: () => new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as AddressInfo).port))),
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

/** Ce que la caméra LSC 3225722 d'Action répond pour de vrai (relevé du 29/11/2026, protocole 3.5). */
export const LSC_CAMERA: Dps = { "101": true, "103": false, "104": true, "105": false, "106": "0", "107": true, "108": "0", "110": 5, "116": true, "119": "4", "120": false, "127": "human", "134": true, "139": false, "140": "0", "150": true, "151": "2", "159": false, "160": 8, "161": false, "170": false, "188": "0", "198": true, "237": false, "239": false, "240": "192.168.0.33", "241": "0", "243": true, "244": true, "245": true, "253": "192.168.0.33" };

/** L'ampoule LSC Smart A60 Spiral (blancs réglables, sans couleur) : points annoncés par son compte, valeurs d'usine. */
export const LSC_BULB: Dps = { "20": true, "21": "white", "22": 1000, "23": 400, "25": "000e0d0000000000000000c80000", "26": 0, "34": false };
