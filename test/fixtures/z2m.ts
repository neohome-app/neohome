/**
 * Messages Zigbee2MQTT (2.x) tels qu'on les attend avec le matériel de La Grange :
 * SONOFF Dongle Plus MG24 (pilote « ember »), ZLinky_TIC sur un Linky triphasé,
 * plus quelques appareils courants. Les exposes reprennent les noms du convertisseur
 * zigbee-herdsman-converters (src/devices/lixee.ts) : `name` = étiquette TIC, `property` = clé MQTT.
 */
import type { Expose, Z2mDevice } from "../../src/zigbee/exposes.js";
import type { ZigbeeTransport } from "../../src/zigbee/bridge.js";

const num = (name: string, property: string, unit?: string): Expose => ({ type: "numeric", name, property, access: 1, unit });
const txt = (name: string, property: string): Expose => ({ type: "text", name, property, access: 1 });

export const ZLINKY_STANDARD_TRI: Expose[] = [
  num("EAST", "current_summ_delivered", "kWh"),
  ...[1, 2, 3, 4, 5, 6].map((i) => num(`EASF0${i}`, `current_tier${i}_summ_delivered`, "kWh")),
  txt("PRM", "site_id"),
  txt("LTARF", "current_price"),
  txt("NGTF", "current_tarif"),
  txt("STGE", "status_register"),
  num("IRMS1", "rms_current", "A"),
  num("IRMS2", "rms_current_ph_b", "A"),
  num("IRMS3", "rms_current_ph_c", "A"),
  num("URMS1", "rms_voltage", "V"),
  num("URMS2", "rms_voltage_ph_b", "V"),
  num("URMS3", "rms_voltage_ph_c", "V"),
  num("SINSTS1", "apparent_power", "VA"),
  num("SINSTS2", "apparent_power_ph_b", "VA"),
  num("SINSTS3", "apparent_power_ph_c", "VA"),
  num("SINSTS", "total_apparent_power", "VA"),
  { type: "numeric", name: "linkquality", property: "linkquality", access: 1, unit: "lqi" },
];

export const ZLINKY_HISTO_TRI_HCHP: Expose[] = [
  num("HCHC", "current_tier1_summ_delivered", "kWh"),
  num("HCHP", "current_tier2_summ_delivered", "kWh"),
  txt("ADCO", "meter_serial_number"),
  num("ISOUSC", "available_power", "A"),
  txt("OPTARIF", "current_tarif"),
  txt("PTEC", "active_register_tier_delivered"),
  num("PAPP", "apparent_power", "VA"),
  num("IINST1", "rms_current", "A"),
  num("IINST2", "rms_current_ph_b", "A"),
  num("IINST3", "rms_current_ph_c", "A"),
  num("IMAX1", "rms_current_max", "A"),
  num("PMAX", "active_power_max", "W"),
  num("HHPHC", "schedule_h_p_h_c"),
  num("PPOT", "presence_potential"),
  txt("MOTDETAT", "MOTDETAT"),
];

const IEEE = {
  coordinator: "0x00124b0029abcdef",
  zlinky: "0x00158d0009aa0001",
  aqara: "0x00158d0001112233",
  door: "0x00158d0004445566",
  plug: "0xa4c1380012345678",
  trv: "0x84fd27fffe123456",
};
export { IEEE };

export const BRIDGE_DEVICES: Z2mDevice[] = [
  { ieee_address: IEEE.coordinator, friendly_name: "Coordinator", type: "Coordinator", definition: null },
  {
    ieee_address: IEEE.zlinky,
    friendly_name: "Linky",
    type: "Router",
    power_source: "Mains (single phase)",
    supported: true,
    interview_completed: true,
    definition: { model: "ZLinky_TIC", vendor: "LiXee", description: "Lixee ZLinky", exposes: ZLINKY_STANDARD_TRI },
  },
  {
    ieee_address: IEEE.aqara,
    friendly_name: "Capteur cave",
    type: "EndDevice",
    power_source: "Battery",
    supported: true,
    interview_completed: true,
    definition: {
      model: "WSDCGQ11LM",
      vendor: "Aqara",
      description: "Temperature and humidity sensor",
      exposes: [
        { type: "numeric", name: "battery", property: "battery", access: 1, unit: "%" },
        { type: "numeric", name: "temperature", property: "temperature", access: 1, unit: "°C" },
        { type: "numeric", name: "humidity", property: "humidity", access: 1, unit: "%" },
        { type: "numeric", name: "pressure", property: "pressure", access: 1, unit: "hPa" },
        { type: "numeric", name: "linkquality", property: "linkquality", access: 1 },
      ],
    },
  },
  {
    ieee_address: IEEE.door,
    friendly_name: "Porte garage",
    type: "EndDevice",
    power_source: "Battery",
    supported: true,
    definition: {
      model: "MCCGQ11LM",
      vendor: "Aqara",
      exposes: [
        { type: "binary", name: "contact", property: "contact", access: 1, value_on: false, value_off: true },
        { type: "numeric", name: "battery", property: "battery", access: 1, unit: "%" },
      ],
    },
  },
  {
    ieee_address: IEEE.plug,
    friendly_name: "Prise sèche-linge",
    type: "Router",
    power_source: "Mains (single phase)",
    supported: true,
    definition: {
      model: "S60ZBTPF",
      vendor: "SONOFF",
      exposes: [
        { type: "switch", features: [{ type: "binary", name: "state", property: "state", access: 7, value_on: "ON", value_off: "OFF" }] },
        { type: "numeric", name: "power", property: "power", access: 5, unit: "W" },
        { type: "numeric", name: "energy", property: "energy", access: 5, unit: "kWh" },
      ],
    },
  },
  {
    ieee_address: IEEE.trv,
    friendly_name: "Tête bureau",
    type: "EndDevice",
    power_source: "Battery",
    supported: true,
    definition: {
      model: "TRVZB",
      vendor: "SONOFF",
      exposes: [
        {
          type: "climate",
          features: [
            { type: "numeric", name: "occupied_heating_setpoint", property: "occupied_heating_setpoint", access: 7, value_min: 4, value_max: 35, value_step: 0.5, unit: "°C" },
            { type: "numeric", name: "local_temperature", property: "local_temperature", access: 5, unit: "°C" },
            { type: "enum", name: "system_mode", property: "system_mode", access: 7, values: ["off", "auto", "heat"] },
          ],
        },
        { type: "numeric", name: "battery", property: "battery", access: 1, unit: "%" },
      ],
    },
  },
];

/** Faux client MQTT : garde ce que NeoHome publie et rejoue ce que Zigbee2MQTT enverrait. */
export class FakeTransport implements ZigbeeTransport {
  connected = true;
  sent: Array<{ topic: string; payload: Record<string, unknown> }> = [];
  private handlers: Array<(topic: string, payload: string, retained?: boolean) => void> = [];
  publish(topic: string, payload: string) {
    this.sent.push({ topic, payload: JSON.parse(payload) as Record<string, unknown> });
  }
  onMessage(h: (topic: string, payload: string, retained?: boolean) => void) {
    this.handlers.push(h);
  }
  emit(topic: string, payload: unknown, retained = false) {
    for (const h of this.handlers) h(topic, typeof payload === "string" ? payload : JSON.stringify(payload), retained);
  }
  close() {}
  /** Ce qu'envoie Zigbee2MQTT au démarrage (messages retenus). */
  boot(base = "zigbee2mqtt", devices: Z2mDevice[] = BRIDGE_DEVICES) {
    this.emit(`${base}/bridge/state`, { state: "online" }, true);
    this.emit(`${base}/bridge/info`, { version: "2.6.0", permit_join: false, coordinator: { type: "EmberZNet", ieee_address: IEEE.coordinator } }, true);
    this.emit(`${base}/bridge/devices`, devices, true);
  }
}
