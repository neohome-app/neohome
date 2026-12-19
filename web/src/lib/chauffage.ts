import { tr } from "./i18n";

/** Les chauffages qu'on propose (même liste que le serveur, HEATING_SOURCES). */
export const HEATING = ["fioul", "gaz", "pac", "electrique", "bois", "autre"] as const;
export type Heating = (typeof HEATING)[number];

export const heatingLabel = (h: Heating): string =>
  ({
    fioul: tr("Chaudière fioul"),
    gaz: tr("Chaudière gaz"),
    pac: tr("Pompe à chaleur"),
    electrique: tr("Radiateurs électriques"),
    bois: tr("Bois ou granulés"),
    autre: tr("Autre"),
  })[h];

/** Une chaudière que NeoHome peut suivre (brûleur, pannes) : par une prise qui mesure, ou par son port de service. */
export const hasBoiler = (h: Heating | undefined | null): boolean => h === "fioul" || h === "gaz" || h === "bois";
