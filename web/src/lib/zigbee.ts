import { tr } from "./i18n";

/** Un réseau Zigbee tel que le serveur le décrit (une clé, son Zigbee2MQTT, ses appareils). */
export interface ZigbeeNet {
  /** « principal », ou l'étiquette du réseau (« garage »…) : c'est ce nom qu'on envoie pour l'ouvrir. */
  id: string;
  label: string | null;
  connected: boolean;
  bridgeOnline: boolean;
  devices: number;
  permitJoin: { active: boolean; endsAt: number | null };
}

/** Le nom du réseau, tel qu'on le montre : « Principal », « Garage »… */
export function netName(n: Pick<ZigbeeNet, "label"> | string | null): string {
  const label = typeof n === "string" || n === null ? n : n.label;
  if (!label || label === "principal") return tr("Principal");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export const netOnline = (n: ZigbeeNet) => n.connected && n.bridgeOnline;

/** Le réseau proposé d'office : le principal s'il répond, sinon le premier qui répond. */
export function defaultNet(nets: ZigbeeNet[]): string {
  return (nets.find((n) => n.id === "principal" && netOnline(n)) ?? nets.find(netOnline) ?? nets[0])?.id ?? "";
}
