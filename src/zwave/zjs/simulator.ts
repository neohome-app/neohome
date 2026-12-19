import { WebSocketServer, type WebSocket } from "ws";
import { valueKey, type NodeState, type ValueId, type ValueMetadata, type ValueState } from "./protocol.js";

/**
 * Simulateur de serveur Z-Wave JS : reproduit le réseau de La Grange (vannes Spirit,
 * prise chaudière Shelly, répéteur Aeotec) et parle le même protocole que le vrai.
 * Sert aux tests, à la démonstration et à préparer la bascule sans toucher à la clé.
 * Les températures évoluent avec les consignes, la chaudière fait ses cycles, et
 * l'inclusion d'une Fibaro ou d'un multicapteur Aeotec se déroule comme en vrai (S2).
 */

const v = (commandClass: number, endpoint: number, property: string, value: unknown, metadata: Partial<ValueMetadata>, propertyKey?: number | string, propertyKeyName?: string): ValueState => ({
  commandClass,
  endpoint,
  property,
  propertyKey,
  propertyKeyName,
  value,
  metadata: { type: typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : "any", readable: true, writeable: false, ...metadata },
});

const SPIRIT_MODES = { "0": "Off", "1": "Heat", "11": "Energy heat", "15": "Full power", "31": "Manufacturer specific" };

function spirit(nodeId: number, name: string, location: string, temp: number, setpoint: number, battery: number): NodeState {
  return {
    nodeId,
    name,
    location,
    status: 4,
    ready: true,
    isListening: false,
    isFrequentListening: "1000ms",
    isSecure: true,
    highestSecurityClass: 0,
    interviewStage: "Complete",
    manufacturerId: 0x0148,
    productType: 0x0003,
    productId: 0x0001,
    firmwareVersion: "0.16",
    label: "Spirit",
    deviceConfig: { manufacturer: "Eurotronic", label: "Spirit", description: "Thermostatic Valve" },
    values: [
      v(49, 0, "Air temperature", temp, { label: "Air temperature", unit: "°C" }),
      v(67, 0, "setpoint", setpoint, { label: "Setpoint (Heating)", unit: "°C", writeable: true, min: 8, max: 28 }, 1, "Heating"),
      v(67, 0, "setpoint", 16, { label: "Setpoint (Energy Save Heating)", unit: "°C", writeable: true, min: 8, max: 28 }, 11, "Energy Save Heating"),
      v(64, 0, "mode", 1, { label: "Thermostat mode", writeable: true, states: SPIRIT_MODES }),
      v(38, 0, "currentValue", 0, { label: "Current value", unit: "%", min: 0, max: 99 }),
      v(38, 0, "targetValue", 0, { label: "Target value", writeable: true, min: 0, max: 99 }),
      v(128, 0, "level", battery, { label: "Battery level", unit: "%", min: 0, max: 100 }),
      v(128, 0, "isLow", false, { label: "Low battery level" }),
      v(112, 0, 8 as unknown as string, 0, { label: "Temperature offset", writeable: true, min: -50, max: 50 }),
      v(112, 0, 2 as unknown as string, 0, { label: "Invert LCD", writeable: true, states: { "0": "No", "1": "Yes" } }),
    ],
  };
}

function laGrange(): NodeState[] {
  return [
    {
      nodeId: 1,
      name: "Clé Z-Wave",
      status: 4,
      ready: true,
      isListening: true,
      isControllerNode: true,
      interviewStage: "Complete",
      label: "ZST39 LR",
      deviceConfig: { manufacturer: "Zooz", label: "ZST39 LR", description: "800 Series Long Range USB Controller" },
      values: [],
    },
    spirit(2, "Radiateur cuisine", "Cuisine", 18.4, 19, 85),
    spirit(3, "Radiateur salon", "Salon", 19.1, 19, 80),
    spirit(4, "Radiateur entrée", "Entrée", 16.8, 17, 75),
    spirit(5, "Radiateur chambre RDC", "Chambre RDC", 17.6, 18, 90),
    {
      nodeId: 6,
      name: "Répéteur couloir RDC",
      status: 4,
      ready: true,
      isListening: true,
      interviewStage: "Complete",
      label: "ZW189",
      deviceConfig: { manufacturer: "Aeotec", label: "ZW189", description: "Range Extender 7" },
      values: [v(112, 0, 1 as unknown as string, 1, { label: "LED indicator", writeable: true })],
    },
    spirit(7, "Radiateur couloir sous-sol", "Sous-sol", 14.2, 16, 100),
    {
      nodeId: 11,
      name: "Prise chaudière",
      status: 4,
      ready: true,
      isListening: true,
      isSecure: true,
      highestSecurityClass: 1,
      interviewStage: "Complete",
      label: "QNPL-0A112",
      deviceConfig: { manufacturer: "Shelly", label: "QNPL-0A112", description: "Wave Plug S" },
      values: [
        v(37, 0, "currentValue", true, { label: "Current value" }),
        v(37, 0, "targetValue", true, { label: "Target value", writeable: true }),
        v(50, 0, "value", 63.2, { label: "Electric Consumption [W]", unit: "W" }, 66049, "Electric_W_Consumed"),
        v(50, 0, "value", 158.1, { label: "Electric Consumption [kWh]", unit: "kWh" }, 65537, "Electric_kWh_Consumed"),
        v(50, 0, "value", 231.4, { label: "Electric Consumption [V]", unit: "V" }, 66561, "Electric_V_Consumed"),
        v(50, 0, "value", 0.9, { label: "Electric Consumption [A]", unit: "A" }, 66817, "Electric_A_Consumed"),
      ],
    },
  ];
}

/** Ce qui arrive quand on fait un triple-clic : une tête Fibaro neuve, puis un multicapteur Aeotec. */
function newcomers(nextId: number): NodeState[] {
  return [
    {
      nodeId: nextId,
      status: 4,
      ready: true,
      isListening: false,
      isFrequentListening: "250ms",
      isSecure: true,
      highestSecurityClass: 1,
      interviewStage: "Complete",
      manufacturerId: 0x010f,
      productType: 0x1301,
      productId: 0x1000,
      firmwareVersion: "4.7",
      label: "FGT001",
      deviceConfig: { manufacturer: "Fibargroup", label: "FGT001", description: "Heat Controller" },
      values: [
        v(49, 1, "Air temperature", 23.9, { label: "Air temperature", unit: "°C" }),
        v(49, 2, "Air temperature", 15.6, { label: "Air temperature", unit: "°C" }),
        v(67, 0, "setpoint", 21, { label: "Setpoint (Heating)", unit: "°C", writeable: true, min: 10, max: 30 }, 1, "Heating"),
        v(64, 0, "mode", 1, { label: "Thermostat mode", writeable: true, states: { "0": "Off", "1": "Heat", "31": "Manufacturer specific" } }),
        v(128, 0, "level", 72, { label: "Battery level", unit: "%" }),
        v(128, 2, "level", 100, { label: "Battery level", unit: "%" }),
        v(50, 0, "value", 0.2, { label: "Electric Consumption [W]", unit: "W" }, 66049, "Electric_W_Consumed"),
        v(112, 0, 1 as unknown as string, 0, { label: "Override schedule duration", writeable: true }),
        v(112, 0, 2 as unknown as string, 1, { label: "Additional functions", writeable: true }),
      ],
    },
    {
      nodeId: nextId,
      status: 2,
      ready: true,
      isListening: false,
      isSecure: true,
      highestSecurityClass: 0,
      interviewStage: "Complete",
      label: "ZW100",
      deviceConfig: { manufacturer: "AEON Labs", label: "ZW100", description: "MultiSensor 6" },
      values: [
        v(49, 0, "Air temperature", 17.3, { label: "Air temperature", unit: "°C" }),
        v(49, 0, "Humidity", 58, { label: "Humidity", unit: "%" }),
        v(49, 0, "Illuminance", 112, { label: "Illuminance", unit: "Lux" }),
        v(49, 0, "Ultraviolet", 0, { label: "Ultraviolet", unit: "UV index" }),
        v(113, 0, "Home Security", 0, { label: "Motion sensor status", states: { "0": "idle", "8": "Motion detection" } }, "Motion sensor status"),
        v(113, 0, "Home Security", 0, { label: "Cover status", states: { "0": "idle", "3": "Tampering, product cover removed" } }, "Cover status"),
        v(128, 0, "level", 100, { label: "Battery level", unit: "%" }),
        v(112, 0, 3 as unknown as string, 240, { label: "PIR timeout", writeable: true, unit: "s" }),
      ],
    },
  ];
}

export interface Simulator {
  url: string;
  port: number;
  close(): Promise<void>;
  /** Accès direct pour les tests. */
  nodes: Map<number, NodeState>;
  /** Fait avancer la physique d'un pas (températures, cycles chaudière). */
  step(): void;
}

export interface SimulatorOptions {
  port?: number;
  host?: string;
  /** Pas de simulation (ms) ; 0 = pas de minuterie (tests). */
  tickMs?: number;
  /** Délais de l'inclusion simulée (ms). */
  inclusionDelayMs?: number;
}

export async function startSimulator(opts: SimulatorOptions = {}): Promise<Simulator> {
  const nodes = new Map<number, NodeState>(laGrange().map((n) => [n.nodeId, n]));
  const wss = new WebSocketServer({ port: opts.port ?? 0, host: opts.host ?? "127.0.0.1" });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const port = (wss.address() as { port: number }).port;
  const clients = new Set<WebSocket>();
  let newcomerIndex = 0;
  let inclusion: { phase: "waiting" | "grant" | "dsk"; pending?: NodeState; timer?: NodeJS.Timeout } | null = null;
  let exclusionTimer: NodeJS.Timeout | null = null;
  const delay = opts.inclusionDelayMs ?? 4_000;

  const broadcast = (event: Record<string, unknown>) => {
    const text = JSON.stringify({ type: "event", event });
    for (const c of clients) c.send(text);
  };
  const find = (nodeId: number, id: ValueId) => nodes.get(nodeId)?.values.find((x) => valueKey(x) === valueKey(id));
  const update = (nodeId: number, id: ValueId, newValue: unknown) => {
    const cur = find(nodeId, id);
    if (!cur) return;
    const prevValue = cur.value;
    cur.value = newValue;
    broadcast({ source: "node", event: "value updated", nodeId, args: { commandClass: cur.commandClass, endpoint: cur.endpoint, property: cur.property, propertyKey: cur.propertyKey, newValue, prevValue } });
  };

  // ---- Physique : températures et chaudière ----
  let boiler = { phase: "standby" as "standby" | "ignition" | "burn", left: 0 };
  const trvIds = () => [...nodes.values()].filter((n) => n.label === "Spirit" || n.label === "FGT001").map((n) => n.nodeId);
  const num = (nodeId: number, id: ValueId) => Number(find(nodeId, id)?.value ?? 0);
  // Air de la pièce, au milieu (ce que mesurerait un thermomètre posé sur un meuble). Une Spirit,
  // collée au radiateur, lit plus chaud que ça quand elle chauffe : c'est ce que corrige la sonde.
  const roomAir = new Map<number, number>();
  const nearRadiator = new Map<number, number>();
  const step = () => {
    const plugOn = find(11, { commandClass: 37, endpoint: 0, property: "currentValue" })?.value === true;
    let demand = false;
    for (const id of trvIds()) {
      const spirit = nodes.get(id)?.label === "Spirit";
      const sensorEp = spirit ? 0 : 2;
      const t = num(id, { commandClass: 49, endpoint: sensorEp, property: "Air temperature" });
      const sp = num(id, { commandClass: 67, endpoint: 0, property: "setpoint", propertyKey: 1 });
      const mode = num(id, { commandClass: 64, endpoint: 0, property: "mode" });
      const wants = mode !== 0 && t < sp - 0.2;
      if (wants) demand = true;
      const heating = wants && plugOn && boiler.phase !== "standby";
      const pos = heating ? Math.min(99, Math.round((sp - t) * 40)) : 0;
      if (spirit) {
        // La pièce chauffe vers 23 °C radiateur ouvert, refroidit vers 9 °C sinon ; la tête lit pièce + écart.
        const bias = nearRadiator.get(id) ?? 0.4;
        const air = roomAir.get(id) ?? t - bias;
        const nextAir = air + ((heating ? 23 : 9) - air) * 0.03;
        const nextBias = bias + ((heating ? 1.8 : 0.4) - bias) * 0.25;
        roomAir.set(id, nextAir);
        nearRadiator.set(id, nextBias);
        const next = Math.round((nextAir + nextBias) * 10) / 10;
        if (Math.abs(next - t) >= 0.1) update(id, { commandClass: 49, endpoint: sensorEp, property: "Air temperature" }, next);
        const curPos = num(id, { commandClass: 38, endpoint: 0, property: "currentValue" });
        if (curPos !== pos) update(id, { commandClass: 38, endpoint: 0, property: "currentValue" }, pos);
      } else {
        const target = heating ? sp + 0.6 : 9;
        const next = Math.round((t + (target - t) * 0.04) * 10) / 10;
        if (Math.abs(next - t) >= 0.1) update(id, { commandClass: 49, endpoint: sensorEp, property: "Air temperature" }, next);
      }
    }
    // Multicapteur Aeotec inclus pendant la démo : il mesure l'air du salon (nœud 3), comme une sonde de pièce.
    const salon = roomAir.get(3);
    for (const n of nodes.values()) {
      if (n.label !== "ZW100" || salon === undefined) continue;
      const id = { commandClass: 49, endpoint: 0, property: "Air temperature" };
      const next = Math.round(salon * 10) / 10;
      if (Math.abs(num(n.nodeId, id) - next) >= 0.1) update(n.nodeId, id, next);
    }
    // Cycles chaudière (profil relevé sur la vraie prise : allumage ~400 W, brûleur ~205 W, veille ~63 W).
    let watts: number;
    if (!plugOn) {
      boiler = { phase: "standby", left: 0 };
      watts = 0;
    } else {
      boiler.left--;
      if (boiler.left <= 0) {
        if (boiler.phase === "standby" && demand) boiler = { phase: "ignition", left: 1 };
        else if (boiler.phase === "ignition") boiler = { phase: "burn", left: 3 };
        else boiler = { phase: "standby", left: 3 };
      }
      watts = boiler.phase === "ignition" ? 380 + Math.round(Math.random() * 180) : boiler.phase === "burn" ? 200 + Math.round(Math.random() * 10) : 61 + Math.round(Math.random() * 8);
    }
    const w = { commandClass: 50, endpoint: 0, property: "value", propertyKey: 66049 };
    if (num(11, w) !== watts) update(11, w, watts);
    const kwh = { commandClass: 50, endpoint: 0, property: "value", propertyKey: 65537 };
    update(11, kwh, Math.round((num(11, kwh) + watts / 60_000) * 1000) / 1000);
  };
  const ticker = opts.tickMs === 0 ? null : setInterval(step, opts.tickMs ?? 60_000);

  // ---- Commandes ----
  const handle = (ws: WebSocket, msg: { messageId: string; command: string; [k: string]: unknown }) => {
    const ok = (result: unknown = {}) => ws.send(JSON.stringify({ type: "result", messageId: msg.messageId, success: true, result }));
    const fail = (message: string) => ws.send(JSON.stringify({ type: "result", messageId: msg.messageId, success: false, errorCode: "zwave_error", message }));
    const nodeId = Number(msg.nodeId);
    switch (msg.command) {
      case "set_api_schema":
      case "initialize":
        return ok();
      case "start_listening":
        return ok({ state: { driver: {}, controller: { homeId: 0xc4761a73, ownNodeId: 1 }, nodes: [...nodes.values()].map((n) => ({ ...n, lastSeen: new Date(Date.now() - 90_000).toISOString() })) } });
      case "node.set_value": {
        const id = msg.valueId as ValueId;
        const cur = find(nodeId, id);
        if (!cur) return fail("Valeur inconnue");
        if (!cur.metadata.writeable) return fail("Valeur en lecture seule");
        ok({ result: { status: 255 } });
        setTimeout(() => {
          update(nodeId, id, msg.value);
          // targetValue → currentValue (prise)
          if (id.commandClass === 37 && id.property === "targetValue") update(nodeId, { ...id, property: "currentValue" }, msg.value);
        }, 300);
        return;
      }
      case "node.poll_value": {
        const cur = find(nodeId, msg.valueId as ValueId);
        return cur ? ok({ value: cur.value }) : fail("Valeur inconnue");
      }
      case "node.refresh_values":
      case "node.refresh_info": {
        ok();
        const node = nodes.get(nodeId);
        setTimeout(() => {
          for (const val of node?.values ?? []) if (val.commandClass !== 112) update(nodeId, val, val.value);
        }, 500);
        return;
      }
      case "node.ping":
        return ok({ responded: nodes.get(nodeId)?.status !== 3 });
      case "controller.begin_inclusion": {
        ok({ success: true });
        broadcast({ source: "controller", event: "inclusion started", secure: true, strategy: 0 });
        const pick = newcomers(Math.max(...nodes.keys()) + 1)[newcomerIndex++ % 2]!;
        inclusion = { phase: "waiting", pending: pick };
        inclusion.timer = setTimeout(() => {
          if (!inclusion) return;
          inclusion.phase = "grant";
          broadcast({ source: "controller", event: "inclusion stopped" });
          broadcast({ source: "controller", event: "grant security classes", requested: { securityClasses: [0, 1], clientSideAuth: false } });
        }, delay);
        return;
      }
      case "controller.grant_security_classes": {
        if (!inclusion || inclusion.phase !== "grant") return fail("Pas d'inclusion en attente");
        ok({ success: true });
        inclusion.phase = "dsk";
        setTimeout(() => broadcast({ source: "controller", event: "validate dsk and enter pin", dsk: "-36410-28512-47263-01825-54128-63081-12755" }), 300);
        return;
      }
      case "controller.validate_dsk_and_enter_pin": {
        if (!inclusion || inclusion.phase !== "dsk" || !inclusion.pending) return fail("Pas de code attendu");
        ok({ success: true });
        const node = inclusion.pending;
        inclusion = null;
        nodes.set(node.nodeId, node);
        setTimeout(() => {
          broadcast({ source: "controller", event: "node added", node, result: { lowSecurity: false } });
          setTimeout(() => broadcast({ source: "node", event: "interview completed", nodeId: node.nodeId, nodeState: node }), 1_500);
        }, 600);
        return;
      }
      case "controller.stop_inclusion":
      case "controller.abort_inclusion":
        if (inclusion?.timer) clearTimeout(inclusion.timer);
        inclusion = null;
        ok({ success: true });
        broadcast({ source: "controller", event: "inclusion stopped" });
        return;
      case "controller.begin_exclusion": {
        ok({ success: true });
        broadcast({ source: "controller", event: "exclusion started" });
        exclusionTimer = setTimeout(() => {
          const last = Math.max(...nodes.keys());
          const victim = last > 11 ? nodes.get(last) : undefined;
          if (victim) nodes.delete(victim.nodeId);
          broadcast({ source: "controller", event: "exclusion stopped" });
          if (victim) broadcast({ source: "controller", event: "node removed", node: { nodeId: victim.nodeId }, reason: 0 });
        }, delay);
        return;
      }
      case "controller.stop_exclusion":
        if (exclusionTimer) clearTimeout(exclusionTimer);
        ok({ success: true });
        broadcast({ source: "controller", event: "exclusion stopped" });
        return;
      case "controller.remove_failed_node": {
        if (nodes.get(nodeId)?.status !== 3) return fail("Le nœud n'est pas en échec");
        nodes.delete(nodeId);
        ok();
        broadcast({ source: "controller", event: "node removed", node: { nodeId }, reason: 7 });
        return;
      }
      default:
        return fail(`Commande non simulée : ${msg.command}`);
    }
  };

  wss.on("connection", (ws) => {
    clients.add(ws);
    ws.send(JSON.stringify({ type: "version", driverVersion: "15.26.0 (simulateur)", serverVersion: "3.4.0", homeId: 0xc4761a73, minSchemaVersion: 0, maxSchemaVersion: 40 }));
    ws.on("message", (data) => {
      try {
        handle(ws, JSON.parse(String(data)));
      } catch {
        /* message illisible */
      }
    });
    ws.on("close", () => clients.delete(ws));
  });

  return {
    url: `ws://127.0.0.1:${port}`,
    port,
    nodes,
    step,
    close: () =>
      new Promise((r) => {
        if (ticker) clearInterval(ticker);
        if (inclusion?.timer) clearTimeout(inclusion.timer);
        if (exclusionTimer) clearTimeout(exclusionTimer);
        for (const c of clients) c.terminate();
        wss.close(() => r());
      }),
  };
}
