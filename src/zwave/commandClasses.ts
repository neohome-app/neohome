/**
 * Command classes Z-Wave utiles pour la maison de La Grange.
 * Z-Wave JS UI peut publier le CC sous forme d'identifiant numérique ("67")
 * ou de nom ("thermostat_setpoint") selon sa config : on normalise vers l'id.
 */
export const CC = {
  BASIC: 32,
  SWITCH_BINARY: 37,
  SWITCH_MULTILEVEL: 38,
  SENSOR_MULTILEVEL: 49,
  METER: 50,
  THERMOSTAT_MODE: 64,
  THERMOSTAT_SETPOINT: 67,
  CONFIGURATION: 112,
  NOTIFICATION: 113,
  MANUFACTURER_SPECIFIC: 114,
  BATTERY: 128,
  WAKE_UP: 132,
  VERSION: 134,
} as const;

const NAME_TO_ID: Record<string, number> = {
  basic: CC.BASIC,
  switch_binary: CC.SWITCH_BINARY,
  binary_switch: CC.SWITCH_BINARY,
  switch_multilevel: CC.SWITCH_MULTILEVEL,
  multilevel_switch: CC.SWITCH_MULTILEVEL,
  sensor_multilevel: CC.SENSOR_MULTILEVEL,
  multilevel_sensor: CC.SENSOR_MULTILEVEL,
  meter: CC.METER,
  thermostat_mode: CC.THERMOSTAT_MODE,
  thermostat_setpoint: CC.THERMOSTAT_SETPOINT,
  configuration: CC.CONFIGURATION,
  notification: CC.NOTIFICATION,
  manufacturer_specific: CC.MANUFACTURER_SPECIFIC,
  battery: CC.BATTERY,
  wake_up: CC.WAKE_UP,
  version: CC.VERSION,
};

export function normalizeCommandClass(segment: string): number | null {
  if (/^\d+$/.test(segment)) return Number(segment);
  const key = segment.toLowerCase().replace(/[\s-]+/g, "_");
  return NAME_TO_ID[key] ?? null;
}
