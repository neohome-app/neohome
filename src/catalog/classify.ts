/**
 * Catalogue du matériel compatible : fonctions pures qui rangent une fiche venue des bases
 * Z-Wave JS et Zigbee (marque normalisée, type NeoHome, capacités, texte de recherche).
 */

export type CatalogProtocol = "zwave" | "zigbee";

export const CATALOG_TYPES = ["heating", "plug", "switch", "light", "sensor", "contact", "motion", "leak", "smoke", "cover", "remote", "lock", "siren", "meter", "repeater", "other"] as const;
export type CatalogType = (typeof CATALOG_TYPES)[number];

export const TYPE_LABELS: Record<CatalogType, string> = {
  heating: "Chauffage",
  plug: "Prise",
  switch: "Interrupteur, module",
  light: "Éclairage",
  sensor: "Capteur",
  contact: "Ouverture",
  motion: "Mouvement",
  leak: "Fuite d'eau",
  smoke: "Fumée, gaz",
  cover: "Volet, store",
  remote: "Télécommande, bouton",
  lock: "Serrure",
  siren: "Sirène, sonnette",
  meter: "Compteur",
  repeater: "Répéteur",
  other: "Autre",
};

/** Sans accents, sans casse, sans ponctuation : « Éclairage LED » → « eclairage led ». */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/* ---------------- Marques ---------------- */

/** Un même fabricant écrit de plusieurs façons selon la base : une seule entrée dans les filtres. */
const BRAND_ALIASES: Array<[RegExp, string]> = [
  [/^fibar/, "Fibaro"],
  [/^(aeon labs|aeotec)/, "Aeotec"],
  [/^eurotronic/, "Eurotronic"],
  [/^(ikea)/, "IKEA"],
  [/^(philips|signify)/, "Philips"],
  [/^(xiaomi|lumi|aqara)/, "Aqara"],
  [/^sonoff|^itead/, "SONOFF"],
  [/^(tuya|tz[e3])/, "Tuya"],
  [/^shelly|^allterco/, "Shelly"],
  [/^(shenzhen neo|neo coolcam)/, "Neo Coolcam"],
  [/^(goap|qubino)/, "Qubino"],
  [/^(heatit|thermofloor)/, "Heatit"],
  [/^(z wave me|zwave me)/, "Z-Wave.Me"],
  [/^(nodon|nod on|id rf)/, "NodOn"],
  [/^(legrand|bticino)/, "Legrand"],
  [/^schneider/, "Schneider Electric"],
  [/^(moes)/, "Moes"],
  [/^(lixee)/, "LiXee"],
  [/^(danfoss)/, "Danfoss"],
  [/^(popp)/, "Popp"],
  [/^(zooz)/, "Zooz"],
  [/^(everspring)/, "Everspring"],
  [/^(philio)/, "Philio"],
  [/^(ledvance|osram)/, "Ledvance / Osram"],
  [/^(innr)/, "Innr"],
  [/^(bosch)/, "Bosch"],
  [/^(somfy)/, "Somfy"],
  [/^(fakro)/, "Fakro"],
  [/^(netatmo)/, "Netatmo"],
  [/^(honeywell|resideo)/, "Honeywell"],
  [/^(ge |jasco)/, "GE / Jasco"],
  [/^(leviton)/, "Leviton"],
  [/^(inovelli)/, "Inovelli"],
  [/^(ring)\b/, "Ring"],
  [/^(yale|assa abloy)/, "Yale"],
  [/^(kwikset)/, "Kwikset"],
  [/^(schlage|allegion)/, "Schlage"],
];

const COMPANY_WORDS = "ltd|limited|inc|incorporated|gmbh|co|corp|corporation|llc|sa|sas|srl|spa|ab|as|bv|oy|ag|kg|group|technology|technologies|electronics|electronic|international|company|holding|holdings";
const COMPANY_WORD = new RegExp(`^(${COMPANY_WORDS})$`);

export function normalizeBrand(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  const key = fold(cleaned);
  for (const [re, name] of BRAND_ALIASES) if (re.test(key)) return name;
  // On garde l'écriture d'origine, sans la forme juridique en queue (« Aeotec Ltd. » → « Aeotec »).
  const words = cleaned.replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (const w of words) {
    if (kept.length && COMPANY_WORD.test(fold(w))) break;
    kept.push(w);
  }
  return kept.join(" ") || cleaned || "Inconnu";
}

export const brandKey = (brand: string) => fold(brand).replace(/ /g, "-");

/* ---------------- Type ---------------- */

/** Mots de la description (en anglais dans les deux bases), du plus précis au plus vague. */
const TEXT_RULES: Array<[RegExp, CatalogType]> = [
  [/\b(thermostat\w*|radiator|trv|heat(ing)? control\w*|heating|heater|hvac|boiler|floor heat\w*|climate)\b/, "heating"],
  [/\b(lock|deadbolt|door ?lock|keypad lock)\b/, "lock"],
  [/\b(siren|chime|doorbell|door bell|strobe)\b/, "siren"],
  [/\b(smoke|carbon monoxide|co detector|co alarm|gas detector|gas sensor|heat alarm|heat detector)\b/, "smoke"],
  [/\b(water leak|leak|flood|water sensor|water detector)\b/, "leak"],
  [/\b(shutter|blind|blinds|shade|shades|curtain|roller|cover|awning|garage door|venetian)\b/, "cover"],
  [/\b(remote|key ?fob|wall controller|scene controller|wallmote|keypad|button|buttons|scene switch|wireless switch|rotary)\b/, "remote"],
  [/\b(door|window|contact|open close|magnet\w*)\b/, "contact"],
  [/\b(motion|pir|presence|occupancy|multi ?sensor)\b/, "motion"],
  [/\b(plug|outlet|socket|power strip)\b/, "plug"],
  [/\b(bulb|lamp|light|lights|led|rgb\w*|dimmer|dimming|downlight|spot|strip|ballast|luminaire)\b/, "light"],
  [/\b(energy meter|power meter|electric meter|clamp|meter)\b/, "meter"],
  [/\b(repeater|range extender|extender|signal booster)\b/, "repeater"],
  [/\b(switch|relay|module|micro|actuator|contactor|insert|nano)\b/, "switch"],
  [/\b(sensor|temperature|humidity|air quality|illuminance|lux|detector|weather|soil|vibration|co2)\b/, "sensor"],
];

export function typeFromText(text: string): CatalogType {
  const t = fold(text);
  for (const [re, type] of TEXT_RULES) if (re.test(t)) return type;
  return "other";
}

/** Capacité exposée par Zigbee2MQTT (aplatie) : type de bloc et nom de propriété. */
export interface FlatExpose {
  /** switch, light, climate, cover, lock, fan… pour un bloc ; sinon numeric, binary, enum. */
  type: string;
  name?: string;
}

export function typeFromExposes(top: string[], props: Set<string>, text: string): CatalogType {
  if (/linky|teleinfo/i.test(text)) return "meter";
  if (top.includes("climate")) return "heating";
  if (top.includes("lock")) return "lock";
  if (top.includes("cover")) return "cover";
  if (top.includes("light")) return "light";
  if (top.includes("switch")) {
    const guessed = typeFromText(text);
    if (guessed === "plug" || guessed === "light" || guessed === "siren") return guessed;
    return "switch";
  }
  if (props.has("water_leak")) return "leak";
  if (props.has("smoke") || props.has("gas") || props.has("carbon_monoxide")) return "smoke";
  if (props.has("contact")) return "contact";
  if (props.has("occupancy") || props.has("presence")) return "motion";
  if (props.has("action")) return "remote";
  if (props.has("warning") || props.has("alarm")) return "siren";
  if (props.has("temperature") || props.has("humidity") || props.has("illuminance") || props.has("co2") || props.has("pm25") || props.has("soil_moisture")) return "sensor";
  if (props.has("power") || props.has("energy")) return "meter";
  return typeFromText(text);
}

/* ---------------- Capacités ---------------- */

/** Ce que l'appareil mesure ou commande, en mots simples (ordre d'affichage). */
export const CAPABILITY_LABELS: Record<string, string> = {
  onoff: "Marche / arrêt",
  dim: "Variation",
  color: "Couleur",
  white: "Blanc chaud / froid",
  setpoint: "Consigne de chauffage",
  position: "Ouverture réglable",
  lock: "Verrouillage",
  temperature: "Température",
  humidity: "Humidité",
  power: "Puissance",
  energy: "Consommation",
  contact: "Ouvert / fermé",
  motion: "Mouvement",
  leak: "Fuite d'eau",
  smoke: "Fumée ou gaz",
  light: "Luminosité",
  air: "Qualité de l'air",
  buttons: "Boutons",
  vibration: "Vibration",
  siren: "Alarme sonore",
  battery: "Pile",
};

const PROP_CAPABILITY: Record<string, string> = {
  state: "onoff",
  brightness: "dim",
  color_xy: "color",
  color_hs: "color",
  color: "color",
  color_temp: "white",
  occupied_heating_setpoint: "setpoint",
  current_heating_setpoint: "setpoint",
  position: "position",
  temperature: "temperature",
  local_temperature: "temperature",
  device_temperature: "",
  humidity: "humidity",
  power: "power",
  energy: "energy",
  contact: "contact",
  occupancy: "motion",
  presence: "motion",
  water_leak: "leak",
  smoke: "smoke",
  gas: "smoke",
  carbon_monoxide: "smoke",
  illuminance: "light",
  illuminance_lux: "light",
  co2: "air",
  voc: "air",
  pm25: "air",
  formaldehyd: "air",
  action: "buttons",
  vibration: "vibration",
  warning: "siren",
  alarm: "siren",
  battery: "battery",
};

export function capabilitiesFromExposes(top: string[], props: Set<string>): string[] {
  const found = new Set<string>();
  if (top.includes("lock")) found.add("lock");
  for (const p of props) {
    const c = PROP_CAPABILITY[p];
    if (c) found.add(c);
  }
  return Object.keys(CAPABILITY_LABELS).filter((c) => found.has(c));
}

/* ---------------- Identifiants ---------------- */

const hex4 = (v: string | number) => (typeof v === "number" ? v : parseInt(String(v), 16)).toString(16).padStart(4, "0");

/** « zwave:010f:0602:1001 » : fabricant, type de produit, produit. */
export function zwaveId(manufacturerId: string | number, productType: string | number, productId: string | number): string {
  return `zwave:${hex4(manufacturerId)}:${hex4(productType)}:${hex4(productId)}`;
}

/** « zigbee:sonoff:snzb-02d » : marque normalisée et référence. */
export function zigbeeId(brand: string, model: string): string {
  return `zigbee:${brandKey(brand)}:${fold(model).replace(/ /g, "-")}`;
}
