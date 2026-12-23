/**
 * Charte des icônes : chaque appareil et chaque pièce a son objet en 3D (public/3d/*.webp),
 * posé sur une tuile de verre dont la teinte dit l'état. Une même règle pour tous :
 *   off     éteint, au repos (verre neutre)
 *   on      allumé (ambre)
 *   heat    chauffe (braise)
 *   cool    fermé, éco, détecté (bleu)
 *   alert   alerte (rouge)
 *   offline ne répond pas (grisé)
 * La navigation et les petits boutons gardent des glyphes plats : sous 32 px, un objet en relief devient une tache.
 */
import type { Device } from "./types";

export type ArtState = "off" | "on" | "heat" | "cool" | "alert" | "offline";
export interface Art {
  src: string;
  state: ArtState;
}

const img = (name: string) => `/3d/${name}.webp`;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Présence vue par un capteur (mouvement ou occupation). */
const presence = (r: Record<string, unknown>) => r.motion === 8 || r.motion === true || r.occupancy === true;

/** L'image d'un type d'appareil et la teinte de sa tuile, d'après ses dernières valeurs. */
export function deviceArt(d: Pick<Device, "kind" | "status" | "readings" | "critical">): Art {
  const r = d.readings ?? {};
  const on = r.on === true;
  if (/dead/i.test(d.status ?? "")) return { src: img(kindImage(d.kind, false, r)), state: "offline" };
  switch (d.kind) {
    case "light":
      return { src: img(on ? "ampoule-on" : "ampoule-off"), state: on ? "on" : "off" };
    case "plug":
      return { src: img(on ? "prise-on" : "prise-off"), state: on ? "on" : "off" };
    case "boiler-plug":
      return { src: img(on ? "prise-on" : "prise-off"), state: on ? "heat" : "off" };
    case "switch":
      return { src: img(on ? "interrupteur-on" : "interrupteur-off"), state: on ? "on" : "off" };
    case "cover": {
      const p = num(r.position);
      const closed = p !== null && p <= 5;
      return { src: img(closed ? "volet-ferme" : "volet-ouvert"), state: closed ? "cool" : "off" };
    }
    case "contact":
      return r.contact === true ? { src: img("contact-ouvert"), state: "alert" } : { src: img("contact-ferme"), state: "off" };
    case "leak":
      return r.leak === true ? { src: img("fuite-alerte"), state: "alert" } : { src: img("fuite-ok"), state: "off" };
    case "smoke":
      return r.smoke === true ? { src: img("fumee-alerte"), state: "alert" } : { src: img("fumee-ok"), state: "off" };
    case "trv":
    case "thermostat": {
      const v = num(r.valvePosition);
      return { src: img(d.kind === "trv" ? "tete" : "thermostat"), state: v !== null && v > 5 ? "heat" : "off" };
    }
    case "boiler":
      return r.burnerOn === true ? { src: img("chaudiere-on"), state: "heat" } : { src: img("chaudiere"), state: "off" };
    case "motion":
      return { src: img("mouvement"), state: presence(r) ? "cool" : "off" };
    case "camera":
      return { src: img("camera"), state: r.camPrivate === true ? "offline" : "off" };
    case "ev-charger": {
      const w = num(r.powerW);
      return { src: img("borne"), state: w !== null && w > 50 ? "cool" : "off" };
    }
    default:
      return { src: img(kindImage(d.kind, on, r)), state: on ? "on" : "off" };
  }
}

/** Le nom de l'image d'un type d'appareil (état de repos sauf `on`). */
function kindImage(kind: string, on: boolean, r: Record<string, unknown>): string {
  switch (kind) {
    case "light":
      return on ? "ampoule-on" : "ampoule-off";
    case "plug":
    case "boiler-plug":
      return on ? "prise-on" : "prise-off";
    case "switch":
      return on ? "interrupteur-on" : "interrupteur-off";
    case "cover":
      return num(r.position) !== null && num(r.position)! <= 5 ? "volet-ferme" : "volet-ouvert";
    case "contact":
      return "contact-ferme";
    case "leak":
      return "fuite-ok";
    case "smoke":
      return "fumee-ok";
    case "trv":
      return "tete";
    case "thermostat":
      return "thermostat";
    case "boiler":
      return "chaudiere";
    case "sensor":
      return "sonde";
    case "motion":
      return "mouvement";
    case "camera":
      return "camera";
    case "meter":
      return "compteur";
    case "ev-charger":
      return "borne";
    case "home-battery":
      return "batterie";
    case "repeater":
      return "repeteur";
    case "controller":
      return "cle-radio";
    // La porte de garage n'a pas encore de capteur de position : un simple bouton, pas de dessin de porte.
    case "gate":
    case "button":
      return "bouton";
    default:
      return "autre";
  }
}

/** L'image d'un type d'appareil, sans état (listes, choix d'un type). */
export const kindArt = (kind: string) => img(kindImage(kind, false, {}));

/** L'objet 3D d'une pièce, d'après son nom (ou l'icône choisie à la main). */
export function roomArt(name: string, icon?: string | null): string {
  const byIcon: Record<string, string> = { sofa: "salon", armchair: "salon", bed: "chambre", baby: "chambre", kitchen: "cuisine", bath: "bain", drop: "bain", door: "entree", lamp: "bureau", car: "garage", cellar: "cave", flame: "chaufferie", house: "maison" };
  if (icon && byIcon[icon]) return img(`piece-${byIcon[icon]}`);
  const n = name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (/salon|sejour|living|tele|wohnzimmer|sala de estar/.test(n)) return img("piece-salon");
  if (/cuisine|kitchen|kuche|cocina/.test(n)) return img("piece-cuisine");
  if (/chambre|bed|dortoir|enfant|schlafzimmer|kinderzimmer|gastezimmer|dormitorio/.test(n)) return img("piece-chambre");
  if (/bain|douche|sdb|toilette|wc|bath|shower|toilet|badezimmer|dusche|bano|aseo/.test(n)) return img("piece-bain");
  if (/entree|couloir|hall|palier|escalier|entrance|landing|stairs|eingang|flur|diele|treppe|entrada|pasillo|escalera/.test(n)) return img("piece-entree");
  if (/bureau|office|study|buro|arbeitszimmer|despacho|oficina/.test(n)) return img("piece-bureau");
  if (/garage|atelier|workshop|werkstatt|garaje|taller/.test(n)) return img("piece-garage");
  if (/cave|cellier|cellar|basement|keller|sotano|bodega|trastero/.test(n)) return img("piece-cave");
  if (/buanderie|lingerie|laverie|laundry|utility|waschkuche|lavadero/.test(n)) return img("piece-buanderie");
  if (/chaufferie|technique|chaudiere|boiler|heizraum|heizung|calderas/.test(n)) return img("piece-chaufferie");
  return img("piece-maison");
}

/** La maison entière (accueil, sélecteur de maisons). */
export const houseArt = () => img("piece-maison");
