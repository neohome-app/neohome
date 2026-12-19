/**
 * Sous-ensemble du protocole WebSocket de zwave-js-server (le serveur intégré à
 * Z-Wave JS UI). NeoHome y lit l'état
 * complet du réseau, reçoit chaque valeur en temps réel et envoie ses ordres.
 */

export interface ValueId {
  commandClass: number;
  endpoint?: number;
  property: string | number;
  propertyKey?: string | number;
}

export interface ValueMetadata {
  type: "number" | "boolean" | "string" | "any" | "duration" | "color" | "buffer" | string;
  readable?: boolean;
  writeable?: boolean;
  label?: string;
  description?: string;
  unit?: string;
  min?: number;
  max?: number;
  steps?: number;
  states?: Record<string, string>;
  ccSpecific?: Record<string, unknown>;
}

export interface ValueState extends ValueId {
  commandClassName?: string;
  propertyName?: string;
  propertyKeyName?: string;
  metadata: ValueMetadata;
  value?: unknown;
}

export interface DeviceConfig {
  manufacturer?: string;
  label?: string;
  description?: string;
}

/** Statut d'un nœud : 0 inconnu, 1 endormi, 2 réveillé, 3 mort, 4 vivant. */
export const NODE_STATUS = ["Unknown", "Asleep", "Awake", "Dead", "Alive"] as const;
export type NodeStatusName = (typeof NODE_STATUS)[number];

export interface NodeState {
  nodeId: number;
  name?: string;
  location?: string;
  status: number;
  ready?: boolean;
  isListening?: boolean;
  isFrequentListening?: boolean | string;
  isControllerNode?: boolean;
  isSecure?: boolean | "unknown";
  highestSecurityClass?: number;
  interviewStage?: string | number;
  manufacturerId?: number;
  productId?: number;
  productType?: number;
  firmwareVersion?: string;
  label?: string;
  deviceConfig?: DeviceConfig;
  lastSeen?: string | number;
  values: ValueState[];
}

export interface ServerVersion {
  type: "version";
  driverVersion: string;
  serverVersion: string;
  homeId?: number;
  minSchemaVersion: number;
  maxSchemaVersion: number;
}

export interface ResultMessage {
  type: "result";
  messageId: string;
  success: boolean;
  result?: unknown;
  errorCode?: string;
  message?: string;
  zwaveErrorMessage?: string;
}

export interface EventMessage {
  type: "event";
  event: { source: "node" | "controller" | "driver"; event: string; nodeId?: number; [k: string]: unknown };
}

export type ServerMessage = ServerVersion | ResultMessage | EventMessage;

/** Classes de sécurité Z-Wave (S2 Unauthenticated, Authenticated, Access Control, S0). */
export const SECURITY_CLASS_NAMES: Record<number, string> = {
  0: "S2 non authentifié",
  1: "S2 authentifié",
  2: "S2 contrôle d'accès",
  7: "S0",
  [-1]: "aucune",
};

/** Clé unique d'une valeur dans un nœud : « cc-endpoint-propriété[-clé] ». */
export function valueKey(v: ValueId): string {
  const base = `${v.commandClass}-${v.endpoint ?? 0}-${String(v.property)}`;
  return v.propertyKey === undefined || v.propertyKey === null || v.propertyKey === "" ? base : `${base}-${String(v.propertyKey)}`;
}

export function statusName(status: number | string | undefined): NodeStatusName {
  if (typeof status === "string") return (NODE_STATUS as readonly string[]).includes(status) ? (status as NodeStatusName) : "Unknown";
  return NODE_STATUS[status ?? 0] ?? "Unknown";
}
