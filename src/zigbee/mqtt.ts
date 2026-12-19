import mqtt from "mqtt";
import { randomBytes } from "node:crypto";
import { ZigbeeError, type ZigbeeTransport } from "./bridge.js";

/** Topics sur lesquels NeoHome a le droit de publier vers Zigbee2MQTT. */
export function zigbeeTopicAllowed(base: string, topic: string): boolean {
  const b = base.replace(/\/+$/, "");
  return topic.startsWith(`${b}/bridge/request/`) || (topic.startsWith(`${b}/`) && topic.endsWith("/set") && !topic.startsWith(`${b}/bridge/`));
}

/**
 * Connexion MQTT dédiée à Zigbee2MQTT. Elle ne publie que sur les demandes au pont
 * (`<base>/bridge/request/…`) et les ordres aux appareils (`<base>/<appareil>/set`) :
 * rien ne peut partir vers les topics Z-Wave, même sur un broker partagé.
 */
export function createZigbeeTransport(opts: {
  url: string;
  username?: string;
  password?: string;
  baseTopic: string;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}): ZigbeeTransport {
  const log = opts.log ?? (() => {});
  const base = opts.baseTopic.replace(/\/+$/, "");
  const client = mqtt.connect(opts.url, {
    clientId: `neohome-zigbee-${randomBytes(3).toString("hex")}`,
    username: opts.username,
    password: opts.password,
    clean: true,
    reconnectPeriod: 5_000,
    connectTimeout: 10_000,
  });
  const handlers: Array<(topic: string, payload: Buffer, retained: boolean) => void> = [];
  client.on("connect", () => {
    log("info", `Zigbee : MQTT connecté à ${opts.url}`);
    client.subscribe(`${base}/#`, { qos: 0 }, (err) => err && log("error", `Zigbee : abonnement échoué (${err.message})`));
  });
  client.on("error", (err) => log("error", `Zigbee MQTT : ${err.message}`));
  client.on("message", (topic, payload, packet) => {
    for (const h of handlers) h(topic, payload, packet.retain);
  });
  return {
    get connected() {
      return client.connected;
    },
    publish(topic, payload) {
      if (!zigbeeTopicAllowed(base, topic)) throw new ZigbeeError(`Publication refusée sur « ${topic} » (hors Zigbee2MQTT)`, 403);
      client.publish(topic, payload, { qos: 0, retain: false });
    },
    onMessage(h) {
      handlers.push(h);
    },
    close: () => client.endAsync(),
  };
}
