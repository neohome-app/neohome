import type { Device } from "../devices.js";

export type HeatMode = "off" | "heat" | "eco" | "boost";

/** Ordres que NeoHome sait donner, quel que soit le protocole. */
export type Action =
  | { action: "setpoint"; value: number } // consigne de chauffe (°C)
  | { action: "mode"; value: HeatMode }
  | { action: "power"; value: boolean } // marche / arrêt d'une prise
  | { action: "light"; value: LightValue } // réglage d'une lumière
  | { action: "cover"; value: CoverValue } // volet roulant, store, porte motorisée
  | { action: "pulse"; value: true }; // impulsion sur un contact sec (porte de garage, portail)

/** Ordre à un volet : aller à une position (0 = fermé, 100 = grand ouvert), ou s'arrêter là où il est. */
export type CoverValue = { position: number } | { stop: true };

/** Ce qu'un volet sait faire en plus d'aller à une position. */
export interface CoverCaps {
  stop: boolean;
}

/**
 * Réglage d'une lumière, commun à tous les protocoles. Seuls les champs donnés changent ;
 * régler la luminosité, le blanc ou la couleur allume la lumière, sauf `on: false`.
 */
export interface LightValue {
  on?: boolean;
  /** Luminosité, de 1 à 100 %. */
  brightness?: number;
  /** Blanc, en kelvins (2200 = bougie, 6500 = lumière du jour). Exclut `color`. */
  kelvin?: number;
  /** Couleur `#rrggbb`. Exclut `kelvin`. */
  color?: string;
}

/** Ce qu'une lumière sait régler en plus de marche / arrêt. */
export interface LightCaps {
  brightness: boolean;
  /** Plage de blancs réglable, absente si le blanc est fixe. */
  kelvin?: { min: number; max: number };
  color: boolean;
}

/** Ce qu'un appareil accepte réellement. */
export interface ActionSet {
  setpoint?: { min: number; max: number; step: number };
  modes?: HeatMode[];
  power?: boolean;
  light?: LightCaps;
  cover?: CoverCaps;
  /** Impulsion (porte de garage, portail) : chaque impulsion fait passer la porte à l'étape suivante. */
  pulse?: boolean;
}

export interface CommandBackend {
  readonly id: string;
  /** Actions disponibles pour cet appareil via ce moteur. */
  actionsFor(device: Device): Promise<ActionSet>;
  send(device: Device, action: Action): Promise<void>;
}

/** Bornes de consigne des vannes Eurotronic Spirit. */
export const TRV_SETPOINT = { min: 8, max: 28, step: 0.5 } as const;
