import { describe, expect, it } from "vitest";
import { adviseCurrent, DEFAULT_SURPLUS, estimateSurplus, subscriptionCapA, type SurplusSettings } from "../src/energy/surplus.js";

const S: SurplusSettings = { ...DEFAULT_SURPLUS, mode: "solar" };

describe("Recharge au soleil : conseil de courant", () => {
  it("met en pause sous 6 A × 3 × 230 V ≈ 4,1 kW en triphasé", () => {
    const a = adviseCurrent({ gridW: -4000, carW: 0 }, S);
    expect(a).toMatchObject({ amps: 0, action: "pause", surplusW: 4000 });
    expect(a.reason).toMatch(/pause/);
  });

  it("démarre à 6 A avec une marge, puis suit le surplus par pas de 690 W", () => {
    expect(adviseCurrent({ gridW: -4200, carW: 0 }, S).amps).toBe(0); // 4,14 kW + 200 W de marge pour démarrer
    expect(adviseCurrent({ gridW: -4500, carW: 0 }, S)).toMatchObject({ amps: 6, action: "charge" });
    expect(adviseCurrent({ gridW: -8000, carW: 0 }, S).amps).toBe(11); // 8000 / 690 = 11,6
    // La voiture tire déjà 4,14 kW et la maison revend encore 2 kW : 6,14 kW pour la voiture.
    expect(adviseCurrent({ gridW: -2000, carW: 4140, currentA: 6 }, S).amps).toBe(8);
  });

  it("ne dépasse pas le maximum de la voiture (16 A)", () => {
    expect(adviseCurrent({ gridW: -15000, carW: 0 }, S).amps).toBe(16);
  });

  it("hystérésis : une recharge en cours tolère 300 W d'achat avant de s'arrêter", () => {
    expect(adviseCurrent({ gridW: 200, carW: 4140, currentA: 6 }, S).amps).toBe(6); // surplus 3,94 kW ≥ 3,84 kW
    expect(adviseCurrent({ gridW: 400, carW: 4140, currentA: 6 }, S).amps).toBe(0); // 3,74 kW : pause
  });

  it("« soleil + minimum » garde 6 A même sans surplus", () => {
    const a = adviseCurrent({ gridW: 500, carW: 0 }, { ...S, mode: "solar+min" });
    expect(a).toMatchObject({ amps: 6, action: "charge" });
    expect(adviseCurrent({ gridW: -9000, carW: 0 }, { ...S, mode: "solar+min" }).amps).toBe(13);
  });

  it("batterie de la maison servie d'abord jusqu'à 90 %", () => {
    // Production − maison : 5 kW, dont 1,5 kW absorbés par la batterie
    const base = { solarW: 6000, houseW: 1000, batteryW: 1500 };
    expect(estimateSurplus({ ...base, batterySoc: 50 }, S)).toBe(3500);
    expect(adviseCurrent({ ...base, batterySoc: 50 }, S).amps).toBe(0);
    expect(estimateSurplus({ ...base, batterySoc: 95 }, S)).toBe(5000);
    expect(adviseCurrent({ ...base, batterySoc: 95 }, S).amps).toBe(7);
    // Avec le compteur : la charge de la batterie est déjà dans gridW ; pleine, elle peut céder sa place.
    expect(estimateSurplus({ gridW: -3000, carW: 0, batteryW: 1500, batterySoc: 50 }, S)).toBe(3000);
    expect(estimateSurplus({ gridW: -3000, carW: 0, batteryW: 1500, batterySoc: 95 }, S)).toBe(4500);
  });

  it("la voiture ne vide pas la batterie de la maison", () => {
    expect(estimateSurplus({ gridW: -4500, carW: 0, batteryW: -800, batterySoc: 60 }, S)).toBe(3700);
    expect(adviseCurrent({ gridW: -4500, carW: 0, batteryW: -800, batterySoc: 60 }, S).amps).toBe(0);
  });

  it("sans mesure du compteur ni de la maison : pause (soleil) ou minimum (soleil + minimum)", () => {
    const a = adviseCurrent({ solarW: 3000, carW: 0 }, S);
    expect(a).toMatchObject({ amps: 0, surplusW: null });
    expect(a.reason).toMatch(/TIC/);
    expect(adviseCurrent({}, { ...S, mode: "solar+min" }).amps).toBe(6);
  });

  it("nuit : pleine puissance en heures creuses, plafonnée par l'abonnement de 9 kVA", () => {
    const night = { ...S, mode: "night" as const };
    // 9 kVA / (3 × 230 V) = 13 A : la Model Y à 16 A × 3 (11 kW) ferait couper le Linky.
    expect(adviseCurrent({ offPeak: true }, night)).toMatchObject({ amps: 13, action: "charge" });
    expect(adviseCurrent({ offPeak: true }, { ...night, subscriptionKva: 12 }).amps).toBe(16);
    // La maison achète déjà 3 kW : il reste 6 kW, soit 8 A.
    expect(adviseCurrent({ offPeak: true, gridW: 3000, carW: 0 }, night).amps).toBe(8);
    expect(adviseCurrent({ offPeak: false }, night)).toMatchObject({ amps: 0, action: "pause" });
    expect(subscriptionCapA({ gridW: 7000, carW: 0 }, night)).toBe(2);
    expect(adviseCurrent({ offPeak: true, gridW: 7000, carW: 0 }, night).action).toBe("pause");
  });

  it("monophasé : le minimum tombe à 1,4 kW", () => {
    const mono = { ...S, phases: 1 as const, maxA: 32 };
    expect(adviseCurrent({ gridW: -1500, carW: 0 }, mono).amps).toBe(0);
    expect(adviseCurrent({ gridW: -1700, carW: 0 }, mono).amps).toBe(7);
  });

  it("pilotage coupé : aucun conseil", () => {
    expect(adviseCurrent({ gridW: -9000 }, { ...S, mode: "off" })).toMatchObject({ amps: null, action: "none" });
  });
});
