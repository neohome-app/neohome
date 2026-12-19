import type { Device } from "../devices.js";

/** Âge au-delà duquel la température d'une tête est tenue pour figée. */
export const MUTE_AFTER_MS = 9 * 60_000;
/** Délai minimal entre deux demandes à une même tête : une tête qui ne répond pas n'est pas harcelée (pile). */
export const ASK_EVERY_MS = 10 * 60_000;

/**
 * Têtes Fibaro dont la température date. Elles écoutent en permanence (FLiRS) et répondent en
 * 1 à 2 s, mais certaines n'envoient pas leur température d'elles-mêmes (plusieurs heures entre
 * deux envois) : la pièce afficherait une valeur figée, et les seuils de hors-gel la verraient
 * avec des heures de retard. Rend celles à relire maintenant, et note qu'on le leur a demandé.
 */
export function muteHeads(
  devices: Device[],
  temperatureAt: (d: Device) => number | undefined,
  asked: Map<string, number>,
  now = Date.now(),
): Device[] {
  const out: Device[] = [];
  for (const d of devices) {
    if (d.integration !== "zwave" || d.kind !== "trv" || d.nodeId === null || !/fibaro/i.test(d.model ?? "")) continue;
    const at = temperatureAt(d);
    // Jamais de température : la tête n'a pas encore été vue, la découverte s'en charge.
    if (at === undefined || now - at <= MUTE_AFTER_MS) continue;
    if (now - (asked.get(d.id) ?? 0) < ASK_EVERY_MS) continue;
    asked.set(d.id, now);
    out.push(d);
  }
  return out;
}
