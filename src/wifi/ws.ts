import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { isLanIPv4 } from "./http.js";
import type { WifiManager } from "./manager.js";

/** Chemin à donner aux Shelly (réglage « Outbound WebSocket ») : ws://<NeoHome>:<port>/wifi/shelly */
export const SHELLY_WS_PATH = "/wifi/shelly";

/**
 * Point d'arrivée des notifications envoyées par les Shelly Gen2+ (WebSocket sortant, voir
 * https://shelly-api-docs.shelly.cloud/gen2/ComponentsAndServices/Ws ; trames NotifyFullStatus /
 * NotifyStatus : https://shelly-api-docs.shelly.cloud/gen2/General/Notifications). Indispensable pour les
 * modèles sur pile (H&T), qui dorment et ne répondent pas à la relève.
 * Accepté seulement depuis le réseau local ; seuls les appareils déjà ajoutés y écrivent des
 * lectures, les autres apparaissent dans « trouvés ».
 */
export function attachShellyWs(server: Server, wifi: WifiManager, log?: (level: "info" | "warn", msg: string) => void) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((req.url ?? "").split("?")[0] !== SHELLY_WS_PATH) {
      // Personne d'autre n'attend de WebSocket ici : on ne laisse pas la connexion pendre.
      if (server.listenerCount("upgrade") === 1) socket.destroy();
      return;
    }
    const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    if (!isLanIPv4(ip)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("message", (data) => {
        try {
          wifi.handleShellyFrame(JSON.parse(data.toString()), ip);
        } catch {
          log?.("warn", `Wi-Fi : trame Shelly illisible depuis ${ip}`);
        }
      });
      ws.on("error", () => {});
    });
  });
  return wss;
}
