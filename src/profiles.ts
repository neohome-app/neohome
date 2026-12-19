import type { HeatMode } from "./commands/types.js";

/**
 * Ce que chaque modèle de vanne accepte réellement. Sans ça, NeoHome enverrait
 * à une Fibaro une consigne qu'elle refuse, ou proposerait un mode qu'elle n'a pas.
 */
export interface ValveProfile {
  id: "spirit" | "fibaro-fgt001" | "generic";
  label: string;
  setpoint: { min: number; max: number; step: number };
  /** Modes que le modèle sait faire (filtrés ensuite par ce que le moteur expose). */
  modes: HeatMode[];
  /** Le mode « arrêt » garde une protection hors-gel. */
  offIsFrostProtection: boolean;
  /** Le modèle a un capteur de température séparé (sur un autre endpoint Z-Wave). */
  externalSensor: boolean;
  /** Libellés propres au modèle. */
  modeLabels: Partial<Record<HeatMode, string>>;
  /** Mémo affiché dans la fiche. */
  notes: string[];
}

const SPIRIT: ValveProfile = {
  id: "spirit",
  label: "Eurotronic Spirit",
  setpoint: { min: 8, max: 28, step: 0.5 },
  modes: ["heat", "eco", "boost", "off"],
  offIsFrostProtection: true,
  externalSensor: false,
  modeLabels: {},
  notes: ["Piles : 2 × AA (LR6) alcalines."],
};

// D'après la notice FIBARO FGT-001 : consigne 10-30 °C depuis le contrôleur,
// mode OFF = vanne fermée avec hors-gel (anneau blanc), batterie intégrée en micro-USB.
const FIBARO: ValveProfile = {
  id: "fibaro-fgt001",
  label: "Fibaro Heat Controller",
  setpoint: { min: 10, max: 30, step: 0.5 },
  modes: ["heat", "off"],
  offIsFrostProtection: true,
  externalSensor: true,
  modeLabels: { off: "Hors-gel" },
  notes: [
    "Batterie intégrée : recharge en micro-USB 5 V (anneau rouge pulsé, puis vert). Batterie à plat = vanne grande ouverte.",
    "Sur la boule : réglage de 16 à 24 °C ; anneau blanc = hors-gel, magenta = grande ouverte.",
    "Capteur de température : pile CR2032, à moins de 5 m de la boule.",
  ],
};

const GENERIC: ValveProfile = { ...SPIRIT, id: "generic", label: "Vanne thermostatique", notes: [] };

export function profileFor(device: { kind: string; model?: string }): ValveProfile | null {
  if (device.kind !== "trv" && device.kind !== "thermostat") return null;
  const m = (device.model ?? "").toLowerCase();
  if (m.includes("fibaro")) return FIBARO;
  if (m.includes("spirit") || m.includes("eurotronic")) return SPIRIT;
  return GENERIC;
}
