import type { Device } from "../devices.js";
import type { Store } from "../store/db.js";
import { valueKey, type ValueId } from "../zwave/zjs/protocol.js";

/** Libellés et unités des lectures connues (appareils dont les entités ne sont pas encore découvertes). */
export const KNOWN: Record<string, { label: string; unit?: string; category: string; type: string; writable?: boolean; states?: Record<string, string> }> = {
  temperature: { label: "Température", unit: "°C", category: "primary", type: "number" },
  humidity: { label: "Humidité", unit: "%", category: "primary", type: "number" },
  setpoint: { label: "Consigne", unit: "°C", category: "control", type: "number", writable: true },
  mode: { label: "Mode", category: "control", type: "number", writable: true },
  valvePosition: { label: "Ouverture de la vanne", unit: "%", category: "sensor", type: "number" },
  on: { label: "Marche / arrêt", category: "control", type: "boolean", writable: true },
  powerW: { label: "Puissance", unit: "W", category: "sensor", type: "number" },
  energyKWh: { label: "Énergie cumulée", unit: "kWh", category: "sensor", type: "number" },
  battery: { label: "Batterie", unit: "%", category: "diagnostic", type: "number" },
  sensorBattery: { label: "Pile du capteur", unit: "%", category: "diagnostic", type: "number" },
  sensorConnected: { label: "Capteur connecté", category: "diagnostic", type: "boolean" },
  charging: { label: "Charge", category: "diagnostic", type: "number", states: { "0": "Pas en charge", "12": "En charge", "13": "Chargée" } },
  illuminance: { label: "Luminosité", unit: "lx", category: "sensor", type: "number" },
  motion: { label: "Mouvement", category: "primary", type: "number" },
  camPrivate: { label: "Caméra masquée", category: "control", type: "boolean" },
  camMotionDetect: { label: "Détection de mouvement", category: "control", type: "boolean" },
  camRecord: { label: "Enregistrement", category: "control", type: "boolean" },
  contact: { label: "Ouverture", category: "primary", type: "number" },
  // Zigbee (Zigbee2MQTT)
  open: { label: "Ouvert", category: "primary", type: "boolean" },
  occupancy: { label: "Présence détectée", category: "primary", type: "boolean" },
  leak: { label: "Fuite d'eau", category: "primary", type: "boolean" },
  smoke: { label: "Fumée", category: "primary", type: "boolean" },
  batteryLow: { label: "Pile faible", category: "diagnostic", type: "boolean" },
  linkquality: { label: "Qualité du signal", unit: "LQI", category: "diagnostic", type: "number" },
  pressure: { label: "Pression", unit: "hPa", category: "sensor", type: "number" },
  co2: { label: "CO₂", unit: "ppm", category: "sensor", type: "number" },
  // Compteur Linky (ZLinky)
  apparentPowerVA: { label: "Puissance appelée", unit: "VA", category: "primary", type: "number" },
  apparentPowerVA1: { label: "Puissance phase 1", unit: "VA", category: "sensor", type: "number" },
  apparentPowerVA2: { label: "Puissance phase 2", unit: "VA", category: "sensor", type: "number" },
  apparentPowerVA3: { label: "Puissance phase 3", unit: "VA", category: "sensor", type: "number" },
  currentA: { label: "Intensité", unit: "A", category: "sensor", type: "number" },
  currentA1: { label: "Intensité phase 1", unit: "A", category: "sensor", type: "number" },
  currentA2: { label: "Intensité phase 2", unit: "A", category: "sensor", type: "number" },
  currentA3: { label: "Intensité phase 3", unit: "A", category: "sensor", type: "number" },
  tariffPeriod: { label: "Période tarifaire", category: "primary", type: "string" },
  tariffCode: { label: "Code tarif du compteur", category: "diagnostic", type: "string" },
  tomorrowColor: { label: "Couleur Tempo de demain", category: "sensor", type: "string", states: { bleu: "Bleu", blanc: "Blanc", rouge: "Rouge" } },
  ticMode: { label: "Mode de la prise TIC", category: "diagnostic", type: "string", states: { standard: "Standard", historique: "Historique" } },
  // Borne de recharge (OCPP)
  status: { label: "État de la borne", category: "primary", type: "string", states: { Available: "Libre", Preparing: "Voiture branchée", Charging: "En charge", SuspendedEV: "Pause (voiture)", SuspendedEVSE: "Pause (borne)", Finishing: "Terminée", Reserved: "Réservée", Unavailable: "Indisponible", Faulted: "En défaut" } },
  plugged: { label: "Voiture branchée", category: "primary", type: "boolean" },
  online: { label: "Reliée à NeoHome", category: "diagnostic", type: "boolean" },
  sessionKWh: { label: "Énergie de la recharge", unit: "kWh", category: "sensor", type: "number" },
  limitA: { label: "Limite de courant", unit: "A", category: "sensor", type: "number" },
  currentL1: { label: "Courant phase 1", unit: "A", category: "sensor", type: "number" },
  currentL2: { label: "Courant phase 2", unit: "A", category: "sensor", type: "number" },
  currentL3: { label: "Courant phase 3", unit: "A", category: "sensor", type: "number" },
  voltageL1: { label: "Tension phase 1", unit: "V", category: "diagnostic", type: "number" },
  voltageL2: { label: "Tension phase 2", unit: "V", category: "diagnostic", type: "number" },
  voltageL3: { label: "Tension phase 3", unit: "V", category: "diagnostic", type: "number" },
  carSoc: { label: "Charge de la voiture", unit: "%", category: "sensor", type: "number" },
  // Batterie solaire (Zendure)
  soc: { label: "Charge de la batterie", unit: "%", category: "primary", type: "number" },
  solarW: { label: "Production solaire", unit: "W", category: "primary", type: "number" },
  homeOutputW: { label: "Envoyé à la maison", unit: "W", category: "sensor", type: "number" },
  gridInputW: { label: "Pris au réseau", unit: "W", category: "sensor", type: "number" },
  batteryW: { label: "Batterie (+ charge, − décharge)", unit: "W", category: "sensor", type: "number" },
  packCount: { label: "Modules de batterie", category: "diagnostic", type: "number" },
  packTempMaxC: { label: "Température des modules", unit: "°C", category: "diagnostic", type: "number" },
  inputLimitW: { label: "Limite de charge", unit: "W", category: "diagnostic", type: "number" },
  outputLimitW: { label: "Limite vers la maison", unit: "W", category: "diagnostic", type: "number" },
  acMode: { label: "Sens", category: "diagnostic", type: "number", states: { "1": "Charge", "2": "Décharge" } },
  // Chaudière (Viessmann Optolink)
  activity: { label: "Activité", category: "primary", type: "string", states: { heating: "Chauffe la maison", hotWater: "Chauffe l'eau chaude", circulating: "Fait circuler l'eau", idle: "En veille" } },
  boilerTemp: { label: "Température de chaudière", unit: "°C", category: "primary", type: "number" },
  hotWaterTemp: { label: "Eau chaude", unit: "°C", category: "primary", type: "number" },
  outsideTemp: { label: "Température extérieure", unit: "°C", category: "sensor", type: "number" },
  flueTemp: { label: "Température des fumées", unit: "°C", category: "sensor", type: "number" },
  flowTarget: { label: "Température de départ visée", unit: "°C", category: "sensor", type: "number" },
  burnerPower: { label: "Puissance du brûleur", unit: "%", category: "primary", type: "number" },
  burnerOn: { label: "Brûleur allumé", category: "sensor", type: "boolean" },
  pumpOn: { label: "Pompe en marche", category: "sensor", type: "boolean" },
  pumpSpeed: { label: "Vitesse de la pompe", unit: "%", category: "sensor", type: "number" },
  valve: { label: "La chaleur va vers", category: "sensor", type: "string", states: { heating: "Le chauffage", hotWater: "L'eau chaude", middle: "Les deux" } },
  burnerStarts: { label: "Démarrages du brûleur", category: "sensor", type: "number" },
  burnerHours: { label: "Heures de brûleur", unit: "h", category: "sensor", type: "number" },
  hotWaterTarget: { label: "Consigne d'eau chaude", unit: "°C", category: "sensor", type: "number" },
  roomTarget: { label: "Consigne d'ambiance", unit: "°C", category: "sensor", type: "number" },
  roomTargetReduced: { label: "Consigne d'ambiance réduite", unit: "°C", category: "sensor", type: "number" },
  boilerMode: { label: "Programme", category: "sensor", type: "number", states: { "0": "Veille (hors gel)", "1": "Eau chaude seulement", "2": "Chauffage et eau", "3": "Réduit en permanence", "4": "Normal en permanence" } },
  ecoMode: { label: "Régime économique", category: "diagnostic", type: "boolean" },
  partyMode: { label: "Régime confort", category: "diagnostic", type: "boolean" },
  curveSlope: { label: "Courbe de chauffe : pente", category: "diagnostic", type: "number" },
  curveLevel: { label: "Courbe de chauffe : niveau", unit: "K", category: "diagnostic", type: "number" },
  lastFault: { label: "Dernier défaut enregistré", category: "diagnostic", type: "string" },
  // Lumières (tous protocoles)
  brightness: { label: "Luminosité", unit: "%", category: "control", type: "number", writable: true },
  colorTemp: { label: "Blanc", unit: "K", category: "control", type: "number", writable: true },
  color: { label: "Couleur", category: "control", type: "string", writable: true },
  lightMode: { label: "Éclairage", category: "sensor", type: "string", states: { white: "Blanc", color: "Couleur", scene: "Scène" } },
  // Volets (HomeKit)
  position: { label: "Ouverture", unit: "%", category: "primary", type: "number", writable: true },
  positionTarget: { label: "Ouverture demandée", unit: "%", category: "diagnostic", type: "number" },
  moving: { label: "Mouvement", category: "sensor", type: "string", states: { opening: "S'ouvre", closing: "Se ferme", stopped: "À l'arrêt" } },
  // Wi-Fi local (Shelly, ESPHome, WiZ)
  voltage: { label: "Tension", unit: "V", category: "sensor", type: "number" },
  powerW1: { label: "Puissance phase 1", unit: "W", category: "sensor", type: "number" },
  powerW2: { label: "Puissance phase 2", unit: "W", category: "sensor", type: "number" },
  powerW3: { label: "Puissance phase 3", unit: "W", category: "sensor", type: "number" },
  voltage1: { label: "Tension phase 1", unit: "V", category: "sensor", type: "number" },
  voltage2: { label: "Tension phase 2", unit: "V", category: "sensor", type: "number" },
  voltage3: { label: "Tension phase 3", unit: "V", category: "sensor", type: "number" },
  energyKWh1: { label: "Énergie phase 1", unit: "kWh", category: "sensor", type: "number" },
  energyKWh2: { label: "Énergie phase 2", unit: "kWh", category: "sensor", type: "number" },
  energyKWh3: { label: "Énergie phase 3", unit: "kWh", category: "sensor", type: "number" },
  energyReturnedKWh: { label: "Énergie renvoyée au réseau", unit: "kWh", category: "sensor", type: "number" },
  deviceTemperature: { label: "Température interne de l'appareil", unit: "°C", category: "diagnostic", type: "number" },
  wifiRssi: { label: "Signal Wi-Fi", unit: "dBm", category: "diagnostic", type: "number" },
};

/** Index du Linky par période, d'après leur étiquette TIC (clé `index_<ÉTIQUETTE>`). */
const INDEX_LABELS: Record<string, string> = {
  HCHC: "heures creuses",
  HCHP: "heures pleines",
  EJPHN: "heures normales (EJP)",
  EJPHPM: "pointe mobile (EJP)",
  BBRHCJB: "Tempo bleu, heures creuses",
  BBRHPJB: "Tempo bleu, heures pleines",
  BBRHCJW: "Tempo blanc, heures creuses",
  BBRHPJW: "Tempo blanc, heures pleines",
  BBRHCJR: "Tempo rouge, heures creuses",
  BBRHPJR: "Tempo rouge, heures pleines",
};

/** Libellé et unité d'une lecture, y compris les clés dynamiques (index du Linky). */
export function knownReading(key: string): (typeof KNOWN)[string] | undefined {
  if (KNOWN[key]) return KNOWN[key];
  // Voies supplémentaires d'un module Wi-Fi (Shelly Pro 4PM : on2, powerW3…).
  const ch = /^([a-zA-Z]+?)(\d)$/.exec(key);
  if (ch && KNOWN[ch[1]!]) return { ...KNOWN[ch[1]!]!, label: `${KNOWN[ch[1]!]!.label} (voie ${ch[2]})` };
  // Entité ESPHome sans équivalent commun : son nom.
  if (key.startsWith("esp_")) {
    const name = key.slice(4).replace(/_/g, " ");
    return { label: name.charAt(0).toUpperCase() + name.slice(1), category: "sensor", type: "number" };
  }
  const m = /^index_([A-Z0-9]+)$/.exec(key);
  if (!m) return undefined;
  const tic = m[1]!;
  const std = /^EASF(\d+)$/.exec(tic);
  const label = std ? `Index période ${Number(std[1])} (${tic})` : INDEX_LABELS[tic] ? `Index ${INDEX_LABELS[tic]}` : `Index ${tic}`;
  return { label, unit: "kWh", category: "sensor", type: "number" };
}

export interface EntityView {
  key: string;
  label: string;
  category: string;
  enabled: boolean;
  writable: boolean;
  type: string;
  unit?: string;
  min?: number;
  max?: number;
  states?: Record<string, string>;
  value: unknown;
  time: number | null;
}

export function entityViews(device: Device, store: Store): EntityView[] {
  const readings = new Map(store.readingsFor(device.id).map((r) => [r.key, r]));
  const rows = store.entities(device.id);
  if (rows.length) {
    const raw = device.nodeId !== null ? new Map(store.valuesForNode(device.nodeId).map((v) => [valueKey({ ...v, propertyKey: v.propertyKey || undefined }), v])) : new Map();
    return rows.map((e) => {
      const r = readings.get(e.key);
      const rv = raw.get(valueKey((e.ref as { valueId: ValueId }).valueId));
      return {
        key: e.key,
        label: e.label,
        category: e.category,
        enabled: e.enabled,
        writable: e.writable,
        type: e.type,
        unit: e.unit ?? KNOWN[e.key]?.unit,
        min: e.min,
        max: e.max,
        states: e.states,
        value: r?.value ?? rv?.value ?? null,
        time: r?.time ?? rv?.time ?? null,
      };
    });
  }
  // Pas encore d'entités : on montre les lectures connues.
  return [...readings.values()]
    .filter((r) => r.key !== "nodeStatus")
    .map((r) => {
      const k = knownReading(r.key);
      return { key: r.key, label: k?.label ?? r.key, category: k?.category ?? "sensor", enabled: true, writable: Boolean(k?.writable), type: k?.type ?? typeof r.value, unit: k?.unit, states: k?.states, value: r.value, time: r.time };
    })
    .sort((a, b) => ["primary", "control", "sensor", "diagnostic"].indexOf(a.category) - ["primary", "control", "sensor", "diagnostic"].indexOf(b.category));
}
