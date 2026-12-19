import { describe, expect, it } from "vitest";
import { tuyaProfile, tuyaReadings, type Dps } from "../src/wifi/tuya.js";
import { lightExtras, optionDps, sceneDps, timerDps, TUYA_SCENES } from "../src/wifi/tuyaLight.js";
import { LSC_BULB } from "./helpers/tuyaDevice.js";

describe("lampe Tuya : scènes, minuterie, options", () => {
  it("l'ampoule LSC : quatre scènes, une minuterie, « ne pas déranger »", () => {
    const x = lightExtras(LSC_BULB);
    expect(x.scenes.map((s) => s.label)).toEqual(["Nuit", "Lecture", "Travail", "Loisirs"]);
    expect(JSON.stringify(x.scenes)).not.toContain("0e0d");
    expect(x.scene).toBeNull(); // en blanc : aucune scène en cours
    expect(x.timer).toEqual({ remaining: 0, max: 86_400 });
    expect(x.options).toMatchObject([{ key: "quiet", label: "Ne pas déranger", value: false }]);
  });

  it("scène en cours reconnue ; une scène réglée dans l'appli reste signalée", () => {
    expect(lightExtras({ ...LSC_BULB, "21": "scene", "25": TUYA_SCENES[1]!.data }).scene).toBe("read");
    expect(lightExtras({ ...LSC_BULB, "21": "scene", "25": "010E0D0000000000000003E801F4" }).scene).toBe("read");
    expect(lightExtras({ ...LSC_BULB, "21": "scene", "25": "050e0d00000000000000012c0064" }).scene).toBe("custom");
  });

  it("une prise ou une vieille ampoule n'ont rien de tout cela", () => {
    expect(lightExtras({ "1": false, "19": 0 })).toEqual({ scenes: [], scene: null, timer: null, options: [] });
    expect(lightExtras({ "1": true, "2": "white", "3": 255 }).scenes).toEqual([]);
  });

  it("lancer une scène allume la lampe dans ce réglage", () => {
    expect(sceneDps(LSC_BULB, "night")).toEqual({ "20": true, "21": "scene", "25": "000e0d0000000000000000c80000" });
    expect(sceneDps(LSC_BULB, "work")).toEqual({ "20": true, "21": "scene", "25": "020e0d0000000000000003e803e8" });
    expect(() => sceneDps(LSC_BULB, "disco")).toThrow(/Scène inconnue/);
    expect(() => sceneDps({ "1": true }, "night")).toThrow(/pas de scènes/);
  });

  it("minuterie : de 0 (annulée) à 24 heures", () => {
    expect(timerDps(LSC_BULB, 1800)).toEqual({ "26": 1800 });
    expect(timerDps(LSC_BULB, 0)).toEqual({ "26": 0 });
    expect(() => timerDps(LSC_BULB, 90_000)).toThrow(/0 à 24 heures/);
    expect(() => timerDps({ "20": true }, 60)).toThrow(/pas de minuterie/);
  });

  it("option inconnue refusée", () => {
    expect(optionDps(LSC_BULB, "quiet", true)).toEqual({ "34": true });
    expect(() => optionDps(LSC_BULB, "autre", true)).toThrow(/pas ce réglage/);
  });

  it("le blanc garde le même pourcentage que dans Smart Life (40 % → 4220 K)", () => {
    const dps: Dps = { ...LSC_BULB, "23": 400 };
    const r = tuyaReadings(tuyaProfile(dps), dps);
    expect(r.colorTemp).toBe(4220);
    expect(Math.round(((Number(r.colorTemp) - 2700) / 3800) * 100)).toBe(40);
  });
});
