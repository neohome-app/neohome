import {
  Armchair,
  BatteryCharging,
  Bath,
  BedDouble,
  Bell,
  Blinds,
  Box,
  Car,
  CircleDot,
  CookingPot,
  DoorOpen,
  Droplets,
  Flame,
  Gauge,
  House,
  Lamp,
  Leaf,
  Luggage,
  Moon,
  Plug,
  Repeat2,
  Snowflake,
  Sofa,
  Sparkles,
  Sun,
  Thermometer,
  Usb,
  Video,
  Warehouse,
  Wind,
  Zap,
  Activity,
  Baby,
  Dog,
  DoorClosed,
  Lightbulb,
  PersonStanding,
  VideoOff,
} from "@lucide/svelte";
import type { Glance } from "./types";

/** Icônes nommées, utilisables pour les pièces et les scènes. */
export const ICONS = {
  sparkles: Sparkles,
  sun: Sun,
  leaf: Leaf,
  suitcase: Luggage,
  snowflake: Snowflake,
  moon: Moon,
  flame: Flame,
  house: House,
  sofa: Sofa,
  bed: BedDouble,
  kitchen: CookingPot,
  door: DoorOpen,
  bath: Bath,
  armchair: Armchair,
  cellar: Warehouse,
  lamp: Lamp,
  baby: Baby,
  dog: Dog,
  car: Car,
  wind: Wind,
  drop: Droplets,
  bolt: Zap,
} as const;
export type IconName = keyof typeof ICONS;

/** Icône devinée d'après le nom de la pièce. */
export function roomIcon(name: string, icon?: string | null) {
  if (icon && icon in ICONS) return ICONS[icon as IconName];
  const n = name.toLowerCase();
  if (/salon|séjour|sejour|living/.test(n)) return Sofa;
  if (/cuisine/.test(n)) return CookingPot;
  if (/chambre|bed/.test(n)) return BedDouble;
  if (/entr[ée]e|couloir|hall/.test(n)) return DoorOpen;
  if (/bain|douche|sdb/.test(n)) return Bath;
  if (/sous-sol|cave|garage|technique|chaufferie/.test(n)) return Warehouse;
  if (/bureau/.test(n)) return Lamp;
  return House;
}

/** Icône d'un type d'appareil. */
export function kindIcon(kind: string) {
  return (
    {
      trv: Thermometer,
      thermostat: Thermometer,
      "boiler-plug": Flame,
      meter: Gauge,
      plug: Plug,
      switch: Zap,
      light: Lamp,
      cover: Blinds,
      gate: Warehouse,
      button: CircleDot,
      sensor: Activity,
      motion: Activity,
      contact: DoorOpen,
      leak: Droplets,
      repeater: Repeat2,
      controller: Usb,
      camera: Video,
      "ev-charger": Car,
      "home-battery": BatteryCharging,
      boiler: Flame,
    } as Record<string, typeof Box>
  )[kind] ?? Box;
}

/** L'icône d'un appareil sur la carte de sa pièce : elle change avec son état. */
export function glanceIcon(g: Pick<Glance, "icon" | "on">) {
  switch (g.icon) {
    case "light":
      return Lightbulb;
    case "plug":
      return Plug;
    case "camera":
      return g.on === false ? VideoOff : Video;
    case "presence":
      return PersonStanding;
    case "sensor":
      return Activity;
    case "heat":
      return g.on ? Flame : Thermometer;
    case "boiler":
      return Flame;
    case "cover":
      return Blinds;
    case "door":
      return g.on ? DoorOpen : DoorClosed;
    case "leak":
      return Droplets;
    default:
      return Box;
  }
}

export { Bell, Gauge };
