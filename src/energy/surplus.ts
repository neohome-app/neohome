/**
 * Recharge de la voiture au soleil : quel courant demander à la borne ?
 *
 * Fonction pure, sans effet : elle CONSEILLE un courant (affiché par GET /api/ev/advice).
 * NeoHome n'envoie encore aucun ordre automatique à la borne.
 *
 * Repères (triphasé, 230 V par phase) :
 *  - 1 A sur les 3 phases ≈ 690 W ;
 *  - minimum de la norme de recharge (IEC 61851) : 6 A, soit ≈ 4,1 kW en triphasé (1,4 kW en monophasé) ;
 *  - Tesla Model Y en AC : 16 A × 3 = 11 kW au plus.
 * En dessous de 6 A la voiture ne charge pas : on met en pause plutôt que de tirer le reste sur le réseau.
 *
 * Calcul du surplus (ce que la voiture peut prendre sans acheter au réseau) :
 *  1. Avec la mesure du compteur (gridW, + = achat, − = revente, voiture comprise) :
 *       surplus = puissance actuelle de la voiture − gridW
 *     (si la maison revend 2 kW pendant que la voiture prend 3 kW, la voiture pourrait prendre 5 kW).
 *  2. Sinon, avec la production et la consommation de la maison HORS voiture :
 *       surplus = solarW − houseW
 *  Puis la batterie de la maison :
 *   - tant que sa charge est sous `batteryFirstUntilSoc`, elle est servie d'abord : la puissance qu'elle
 *     absorbe n'est pas comptée pour la voiture (méthode 1 : déjà déduite ; méthode 2 : retirée) ;
 *   - au-dessus, ce qu'elle absorbe peut aller à la voiture (on l'ajoute au surplus) ;
 *   - si elle se décharge, la voiture ne doit pas la vider : sa décharge est retirée du surplus.
 *
 * Hystérésis : pour ne pas démarrer / arrêter sans cesse quand un nuage passe, il faut
 * `startMarginW` de plus que le minimum pour démarrer, et on tolère `stopToleranceW` d'achat avant d'arrêter.
 *
 * Abonnement : le courant est aussi plafonné pour que l'achat au réseau (maison + voiture − soleil) reste sous la
 * puissance souscrite — sinon le Linky coupe. 9 kVA en triphasé ≈ 13 A par phase EN TOUT : la voiture seule
 * à 16 A × 3 (11 kW) dépasse un abonnement de 9 kVA.
 */

export type SurplusMode = "off" | "solar" | "solar+min" | "night";

export interface SurplusSettings {
  /** off : pas de pilotage (pleine puissance) ; solar : seulement le surplus ; solar+min : surplus, au moins minA ; night : pleine puissance en heures creuses seulement. */
  mode: SurplusMode;
  minA: number;
  maxA: number;
  phases: 1 | 3;
  /** La batterie de la maison est servie d'abord jusqu'à ce niveau (%). */
  batteryFirstUntilSoc: number;
  /** Puissance souscrite (kVA) ; 0 = pas de plafond. */
  subscriptionKva: number;
}

export const DEFAULT_SURPLUS: SurplusSettings = { mode: "solar", minA: 6, maxA: 16, phases: 3, batteryFirstUntilSoc: 90, subscriptionKva: 9 };

export interface SurplusInput {
  /** Production solaire (W). */
  solarW?: number | null;
  /** Consommation de la maison hors voiture (W). */
  houseW?: number | null;
  /** Compteur : + achat, − revente (W), voiture comprise. */
  gridW?: number | null;
  /** Puissance que tire la voiture en ce moment (W). */
  carW?: number | null;
  /** Charge de la batterie de la maison (%). */
  batterySoc?: number | null;
  /** Batterie de la maison : + en charge, − en décharge (W). */
  batteryW?: number | null;
  /** Courant conseillé au tour précédent (A), pour l'hystérésis. */
  currentA?: number | null;
  /** Heures creuses en ce moment (mode « night »). */
  offPeak?: boolean;
}

export interface SurplusAdvice {
  /** Courant à demander (A par phase) ; 0 = pause ; null = rien à conseiller (pilotage coupé). */
  amps: number | null;
  action: "charge" | "pause" | "none";
  /** Surplus estimé (W), null s'il manque des mesures. */
  surplusW: number | null;
  /** Explication en français, pour l'interface. */
  reason: string;
}

export const VOLTS = 230;
const startMarginW = 200;
const stopToleranceW = 300;

const known = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const kw = (w: number) => `${(w / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} kW`;

/** Surplus disponible pour la voiture (W), ou null si les mesures manquent. */
export function estimateSurplus(input: SurplusInput, s: SurplusSettings): number | null {
  const car = known(input.carW) ? Math.max(0, input.carW) : 0;
  const batteryW = known(input.batteryW) ? input.batteryW : 0;
  const batteryFirst = known(input.batterySoc) && input.batterySoc < s.batteryFirstUntilSoc;
  let surplus: number;
  if (known(input.gridW)) {
    surplus = car - input.gridW;
    // Batterie pleine (assez) : ce qu'elle absorbe peut aller à la voiture.
    if (batteryW > 0 && !batteryFirst) surplus += batteryW;
  } else if (known(input.solarW) && known(input.houseW)) {
    surplus = input.solarW - input.houseW;
    // Batterie servie d'abord : sa charge est réservée.
    if (batteryW > 0 && batteryFirst) surplus -= batteryW;
  } else return null;
  // Batterie qui se décharge : la voiture ne doit pas la vider.
  if (batteryW < 0) surplus += batteryW;
  return Math.round(surplus);
}

/** Plafond de courant imposé par l'abonnement (A), ou null si inconnu. */
export function subscriptionCapA(input: SurplusInput, s: SurplusSettings): number | null {
  if (!s.subscriptionKva) return null;
  // Le Linky surveille ce qui est ACHETÉ au réseau : on retire ce que la maison achète déjà sans la voiture
  // (négatif s'il y a du soleil). Sans mesure, on suppose 0 : la voiture seule doit tenir dans l'abonnement.
  let base = 0;
  if (known(input.gridW)) base = input.gridW - (known(input.carW) ? Math.max(0, input.carW) : 0);
  else if (known(input.houseW)) base = input.houseW - (known(input.solarW) ? input.solarW : 0);
  return Math.floor((s.subscriptionKva * 1000 - base) / (VOLTS * s.phases));
}

export function adviseCurrent(input: SurplusInput, s: SurplusSettings = DEFAULT_SURPLUS): SurplusAdvice {
  const perAmp = VOLTS * s.phases;
  const minW = s.minA * perAmp;
  const cap = subscriptionCapA(input, s);
  const clamp = (a: number) => Math.min(s.maxA, cap ?? s.maxA, a);
  const surplusW = estimateSurplus(input, s);

  const full = (why: string): SurplusAdvice => {
    const a = clamp(s.maxA);
    if (a < s.minA) return { amps: 0, action: "pause", surplusW, reason: `La maison consomme déjà trop pour l'abonnement de ${s.subscriptionKva} kVA : pause.` };
    return { amps: a, action: "charge", surplusW, reason: a < s.maxA ? `${why} Limité à ${a} A pour rester sous ${s.subscriptionKva} kVA.` : why };
  };

  switch (s.mode) {
    case "off":
      return { ...full("Pilotage solaire coupé : la borne charge normalement."), action: "none", amps: null };
    case "night":
      if (input.offPeak) return full(`Heures creuses : pleine puissance (${s.maxA} A).`);
      return { amps: 0, action: "pause", surplusW, reason: "Recharge réservée aux heures creuses : pause en attendant." };
  }

  // Modes solaires
  if (surplusW === null) {
    if (s.mode === "solar+min") return { amps: clamp(s.minA), action: "charge", surplusW, reason: `Surplus inconnu (il manque la mesure du compteur ou de la maison) : minimum de ${s.minA} A.` };
    return { amps: 0, action: "pause", surplusW, reason: "Surplus inconnu : il manque la mesure du compteur (module TIC du Linky) ou de la consommation de la maison." };
  }

  const wasCharging = known(input.currentA) && input.currentA >= s.minA;
  const threshold = wasCharging ? minW - stopToleranceW : minW + startMarginW;
  const solarA = Math.floor(surplusW / perAmp);

  if (surplusW < threshold) {
    if (s.mode === "solar+min") {
      const a = clamp(s.minA);
      return a >= s.minA
        ? { amps: a, action: "charge", surplusW, reason: `Surplus de ${kw(Math.max(0, surplusW))}, sous le minimum de ${kw(minW)} : on garde ${s.minA} A (le reste vient du réseau).` }
        : { amps: 0, action: "pause", surplusW, reason: `Abonnement de ${s.subscriptionKva} kVA atteint : pause.` };
    }
    return { amps: 0, action: "pause", surplusW, reason: `Surplus de ${kw(Math.max(0, surplusW))}, sous le minimum de ${s.minA} A (${kw(minW)}) : pause.` };
  }

  const a = clamp(Math.max(s.minA, solarA));
  if (a < s.minA) return { amps: 0, action: "pause", surplusW, reason: `Abonnement de ${s.subscriptionKva} kVA atteint : pause.` };
  return { amps: a, action: "charge", surplusW, reason: `Surplus de ${kw(surplusW)} : ${a} A sur ${s.phases === 3 ? "3 phases" : "1 phase"} (${kw(a * perAmp)}).` };
}
