import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import { randomBytes } from "node:crypto";

export type MessageHandler = (topic: string, payload: Buffer, retained: boolean) => void;

export interface Listener {
  readonly connected: boolean;
  onMessage(handler: MessageHandler): void;
  close(): Promise<void>;
}

export class MqttWriteBlockedError extends Error {
  constructor(topic: string) {
    super(
      `NeoHome est en mode écoute seule : publication refusée sur "${topic}". ` +
        `Passe MQTT_WRITE_ENABLED=true seulement si NeoHome est seul à piloter ces appareils.`,
    );
    this.name = "MqttWriteBlockedError";
  }
}

/**
 * Neutralise toute écriture sur un client MQTT. Quand un autre logiciel pilote
 * encore les vannes, une publication de NeoHome pourrait entrer en conflit
 * avec lui (ou couper la chaudière). On verrouille donc
 * au niveau du client, pas seulement par convention.
 */
export function lockWrites(client: MqttClient): MqttClient {
  const blocked = (topic: unknown) => {
    throw new MqttWriteBlockedError(String(topic));
  };
  client.publish = blocked as unknown as MqttClient["publish"];
  client.publishAsync = (async (topic: string) => blocked(topic)) as unknown as MqttClient["publishAsync"];
  return client;
}

export interface ListenerOptions {
  url: string;
  username?: string;
  password?: string;
  topics: string[];
  writeEnabled: boolean;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

export function createListener(opts: ListenerOptions): Listener {
  const log = opts.log ?? (() => {});
  const clientOptions: IClientOptions = {
    clientId: `neohome-listener-${randomBytes(3).toString("hex")}`,
    username: opts.username,
    password: opts.password,
    clean: true,
    reconnectPeriod: 5_000,
    connectTimeout: 10_000,
  };

  const client = mqtt.connect(opts.url, clientOptions);
  if (!opts.writeEnabled) lockWrites(client);

  const handlers: MessageHandler[] = [];

  client.on("connect", () => {
    log("info", `MQTT connecté à ${opts.url} (${opts.writeEnabled ? "lecture/écriture" : "écoute seule"})`);
    client.subscribe(opts.topics, { qos: 0 }, (err) => {
      if (err) log("error", `Abonnement échoué : ${err.message}`);
      else log("info", `Abonné à : ${opts.topics.join(", ")}`);
    });
  });
  client.on("reconnect", () => log("warn", "MQTT : reconnexion…"));
  client.on("error", (err) => log("error", `MQTT : ${err.message}`));
  client.on("message", (topic, payload, packet) => {
    for (const h of handlers) {
      try {
        h(topic, payload, packet.retain);
      } catch (err) {
        log("error", `Handler MQTT en erreur sur ${topic} : ${(err as Error).message}`);
      }
    }
  });

  return {
    get connected() {
      return client.connected;
    },
    onMessage(handler) {
      handlers.push(handler);
    },
    close: () => client.endAsync(),
  };
}

/**
 * Connexion dédiée à l'administration Z-Wave : ne publie que sur les topics
 * acceptés par `allowTopic` (l'API Z-Wave JS UI, liste blanche en amont).
 */
export function createAdminConnection(opts: {
  url: string;
  username?: string;
  password?: string;
  topics: string[];
  allowTopic: (topic: string) => boolean;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}) {
  const log = opts.log ?? (() => {});
  const client = mqtt.connect(opts.url, {
    clientId: `neohome-admin-${randomBytes(3).toString("hex")}`,
    username: opts.username,
    password: opts.password,
    clean: true,
    reconnectPeriod: 5_000,
    connectTimeout: 10_000,
  });
  const handlers: Array<(topic: string, payload: Buffer) => void> = [];
  client.on("connect", () => {
    log("info", "MQTT admin Z-Wave connecté");
    client.subscribe(opts.topics, { qos: 0 }, (err) => err && log("error", `Abonnement admin échoué : ${err.message}`));
  });
  client.on("error", (err) => log("error", `MQTT admin : ${err.message}`));
  client.on("message", (topic, payload) => {
    for (const h of handlers) h(topic, payload);
  });
  return {
    get connected() {
      return client.connected;
    },
    publish(topic: string, payload: string) {
      if (!opts.allowTopic(topic)) throw new MqttWriteBlockedError(topic);
      client.publish(topic, payload, { qos: 0, retain: false });
    },
    onMessage(h: (topic: string, payload: Buffer) => void) {
      handlers.push(h);
    },
    close: () => client.endAsync(),
  };
}
