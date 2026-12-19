import type { HomeData } from "./types";

/**
 * Ce que la maison a pour se chauffer. Une installation neuve n'a rien : tant que personne n'a
 * déclaré de chaudière (une prise « Prise de la chaudière »), de vanne ou de thermostat, NeoHome
 * ne montre ni la page Chaudière, ni le planning, ni les modes Présent / Absent / Hors-gel.
 */
export const hasBoiler = (h: HomeData | null): boolean => h?.boiler != null;

export const hasHeating = (h: HomeData | null): boolean => hasBoiler(h) || (h?.rooms ?? []).some((r) => r.heaters > 0);
