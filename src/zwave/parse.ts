import { normalizeCommandClass } from "./commandClasses.js";

/** Une valeur Z-Wave publiée par Z-Wave JS UI. */
export interface ZwaveValue {
  kind: "value";
  /** Identifiant du nœud si on le reconnaît (nodeID_12 ou 12), sinon null. */
  nodeId: number | null;
  /** Segment brut désignant le nœud (id ou nom). */
  nodeRef: string;
  commandClass: number | null;
  commandClassRaw: string;
  endpoint: number;
  property: string;
  propertyKey: string | null;
  value: unknown;
  /** Horodatage fourni par la passerelle (ms), sinon celui de réception. */
  time: number;
}

/** Statut de nœud (Alive / Dead / Asleep…) publié sur `<node>/status`. */
export interface ZwaveNodeStatus {
  kind: "status";
  nodeId: number | null;
  nodeRef: string;
  status: unknown;
  time: number;
}

export type ZwaveMessage = ZwaveValue | ZwaveNodeStatus;

/** Topics internes de la passerelle qu'on ignore pour l'état des appareils. */
const GATEWAY_SEGMENTS = new Set(["_CLIENTS", "_EVENTS", "driver", "broadcast", "multicast"]);

export function parseNodeRef(segment: string): number | null {
  const m = /^(?:nodeID_)?(\d+)$/i.exec(segment);
  return m ? Number(m[1]) : null;
}

export function decodePayload(payload: Buffer | string, receivedAt: number): { value: unknown; time: number } {
  const text = typeof payload === "string" ? payload : payload.toString("utf8");
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "value" in parsed) {
      const obj = parsed as { value: unknown; time?: unknown };
      return { value: obj.value, time: typeof obj.time === "number" ? obj.time : receivedAt };
    }
    return { value: parsed, time: receivedAt };
  } catch {
    return { value: text, time: receivedAt };
  }
}

/**
 * Parse un topic Z-Wave JS UI :
 *   <prefix>/[<location>/]<node>/<cc>/<endpoint>/<property>[/<propertyKey>]
 *   <prefix>/[<location>/]<node>/status
 *
 * La disposition exacte dépend des options de la passerelle (noms de nœuds,
 * emplacements, CC en nom ou en id). Le parseur cherche le premier triplet
 * <cc>/<endpoint numérique>/<property> plausible plutôt que d'imposer un
 * format fixe. Ce qui n'est pas reconnu renvoie null et reste visible dans
 * le journal brut pour ajuster.
 */
export function parseZwaveTopic(
  prefix: string,
  topic: string,
  payload: Buffer | string,
  receivedAt: number = Date.now(),
): ZwaveMessage | null {
  const cleanPrefix = prefix.replace(/\/+$/, "");
  if (topic !== cleanPrefix && !topic.startsWith(cleanPrefix + "/")) return null;

  const segments = topic.slice(cleanPrefix.length + 1).split("/").filter(Boolean);
  if (segments.length === 0 || GATEWAY_SEGMENTS.has(segments[0]!)) return null;

  const { value, time } = decodePayload(payload, receivedAt);

  // <node>/status (ou <location>/<node>/status)
  if (segments.at(-1) === "status" && segments.length <= 3) {
    const nodeRef = segments.at(-2)!;
    // Z-Wave JS UI publie {time, value: <bool>, status: "Alive"|"Dead"|"Asleep"|…}
    let status: unknown = value;
    try {
      const obj = JSON.parse(typeof payload === "string" ? payload : payload.toString("utf8")) as { status?: unknown };
      if (obj && typeof obj === "object" && typeof obj.status === "string") status = obj.status;
    } catch {
      /* payload brut : on garde la valeur décodée */
    }
    return { kind: "status", nodeId: parseNodeRef(nodeRef), nodeRef, status, time };
  }

  // On cherche i tel que segments[i] = cc, segments[i+1] = endpoint, segments[i+2] = property.
  for (let i = 1; i + 2 < segments.length; i++) {
    const ccRaw = segments[i]!;
    const endpointRaw = segments[i + 1]!;
    const commandClass = normalizeCommandClass(ccRaw);
    if (commandClass === null || !/^\d+$/.test(endpointRaw)) continue;

    const nodeRef = segments[i - 1]!;
    const rest = segments.slice(i + 2);
    return {
      kind: "value",
      nodeId: parseNodeRef(nodeRef),
      nodeRef,
      commandClass,
      commandClassRaw: ccRaw,
      endpoint: Number(endpointRaw),
      property: rest[0]!,
      propertyKey: rest.length > 1 ? rest.slice(1).join("/") : null,
      value,
      time,
    };
  }

  return null;
}
