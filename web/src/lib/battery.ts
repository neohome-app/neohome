import { tr } from "./i18n";
import type { Device } from "./types";

/** En dessous de ce seuil, la batterie clignote en rouge partout. */
export const BATTERY_ALERT = 20;

export type Batt = { label: string; short: string; value: number };

/** Batteries connues d'un appareil (la tête, et la pile de son capteur s'il en a un). */
export function batteries(d: Device): Batt[] {
  const out: Batt[] = [];
  if (typeof d.readings.battery === "number") out.push({ label: tr("Batterie"), short: tr("Batterie"), value: d.readings.battery });
  if (typeof d.readings.sensorBattery === "number") out.push({ label: tr("Pile du capteur"), short: tr("Capteur"), value: d.readings.sensorBattery });
  return out;
}

export const lowBatteries = (d: Device) => batteries(d).filter((b) => b.value < BATTERY_ALERT);

/** État de charge d'une batterie rechargeable (Fibaro) : null si l'appareil ne le dit pas. */
export function chargeState(d: Device): "charging" | "full" | "idle" | null {
  const c = d.readings.charging;
  if (typeof c !== "number") return null;
  return c === 12 ? "charging" : c === 13 ? "full" : "idle";
}

/** Plages « en charge » à partir de l'historique de l'état de charge. */
export function chargingBands(points: Array<[number, number]>, end: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start: number | null = null;
  for (const [t, v] of points) {
    if (v === 12 && start === null) start = t;
    else if (v !== 12 && start !== null) {
      out.push([start, t]);
      start = null;
    }
  }
  if (start !== null) out.push([start, end]);
  return out;
}

/** Flèche de tendance : seulement si la batterie a bougé d'au moins 2 points en une heure. */
export function trendArrow(d: Device): "up" | "down" | null {
  const t = d.batteryTrend;
  if (!t || Math.abs(t.delta) < 2) return null;
  return t.delta > 0 ? "up" : "down";
}

/** Capteur externe : true/false si la tête le dit, null sinon. */
export const sensorLink = (d: Device): boolean | null => (typeof d.readings.sensorConnected === "boolean" ? d.readings.sensorConnected : null);
