import { describe, expect, it } from "vitest";
import { tuyaActions, tuyaKind, tuyaProfile, tuyaReadings, type Dps } from "../src/wifi/tuya.js";
import { cameraHasPtz, cameraInfo, cameraMove, cameraSet, cameraSettings, isTuyaCamera, nudgePlan } from "../src/wifi/tuyaCamera.js";
import { LSC_CAMERA } from "./helpers/tuyaDevice.js";

const LSC_PLUG: Dps = { "1": false, "9": 0, "18": 0, "19": 0, "20": 2271, "21": 1 };

describe("caméra Tuya : reconnaissance", () => {
  it("la caméra LSC est reconnue comme caméra, sans marche / arrêt", () => {
    expect(isTuyaCamera(LSC_CAMERA)).toBe(true);
    const p = tuyaProfile(LSC_CAMERA);
    expect(p).toEqual({ kind: "camera", power: null, metering: false });
    expect(tuyaKind(p)).toBe("camera");
    expect(tuyaActions(p)).toEqual({});
    expect(tuyaReadings(p, LSC_CAMERA)).toEqual({ camPrivate: false, camMotionDetect: true, camRecord: true });
  });

  it("une prise, une lumière ou un appareil inconnu ne sont pas pris pour une caméra", () => {
    expect(isTuyaCamera(LSC_PLUG)).toBe(false);
    expect(isTuyaCamera({ "20": true, "21": "white", "22": 500 })).toBe(false);
    expect(isTuyaCamera({ "101": "x", "102": 3 })).toBe(false);
    expect(tuyaProfile(LSC_PLUG).kind).toBe("plug");
  });
});

describe("caméra Tuya : réglages", () => {
  it("ne montre que les réglages que la caméra annonce, avec leur valeur", () => {
    const s = cameraSettings(LSC_CAMERA);
    expect(s.map((x) => x.key)).toEqual(["private", "indicator", "flip", "watermark", "wdr", "nightVision", "antiFlicker", "motion", "motionSensitivity", "humanFilter", "tracking", "markObjects", "autoSiren", "siren", "soundDetect", "soundSensitivity", "volume", "record", "recordMode", "onvif"]);
    expect(s.find((x) => x.key === "nightVision")).toMatchObject({ dp: "108", type: "select", value: "0", options: { "0": "Automatique", "1": "Éteinte", "2": "Allumée" } });
    expect(s.find((x) => x.key === "volume")).toMatchObject({ value: 8, min: 1, max: 10 });
    expect(s.find((x) => x.key === "onvif")).toMatchObject({ value: false, group: "network" });
    // Une caméra plus simple : moins de réglages, pas de rotation.
    expect(cameraSettings({ "105": false, "134": true }).map((x) => x.key)).toEqual(["private", "motion"]);
  });

  it("une valeur hors de la liste connue reste affichée", () => {
    expect(cameraSettings({ ...LSC_CAMERA, "108": "3" }).find((x) => x.key === "nightVision")!.options).toMatchObject({ "3": "Autre (3)" });
  });

  it("carte SD et flux local : informations en clair", () => {
    expect(cameraInfo(LSC_CAMERA)).toEqual([{ key: "sd", label: "Carte SD", value: "absente" }]);
    expect(cameraInfo({ ...LSC_CAMERA, "110": 1, "109": "31166976|1048576|30118400", "237": true })).toEqual([
      { key: "sd", label: "Carte SD", value: "en place" },
      { key: "sdUsed", label: "Carte SD utilisée", value: "3 % de 30 Go" },
      { key: "onvifHost", label: "Adresse du flux local", value: "192.168.0.33" },
    ]);
  });

  it("un réglage devient le bon point de données ; valeurs fausses refusées", () => {
    expect(cameraSet(LSC_CAMERA, "private", true)).toEqual({ "105": true });
    expect(cameraSet(LSC_CAMERA, "nightVision", "2")).toEqual({ "108": "2" });
    expect(cameraSet(LSC_CAMERA, "volume", 3.4)).toEqual({ "160": 3 });
    expect(cameraSet(LSC_CAMERA, "onvif", true)).toEqual({ "237": true });
    expect(() => cameraSet(LSC_CAMERA, "nightVision", "9")).toThrow(/Choix inconnu/);
    expect(() => cameraSet(LSC_CAMERA, "private", "oui")).toThrow(/Valeur invalide/);
    expect(() => cameraSet(LSC_CAMERA, "volume", 11)).toThrow(/de 1 à 10/);
    expect(() => cameraSet(LSC_CAMERA, "inconnu", true)).toThrow(/pas ce réglage/);
    // Réglage connu de NeoHome mais absent de cette caméra.
    expect(() => cameraSet({ "105": false, "134": true }, "nightVision", "1")).toThrow(/pas ce réglage/);
  });
});

describe("caméra Tuya : rotation", () => {
  it("huit directions, et l'arrêt", () => {
    expect(cameraHasPtz(LSC_CAMERA)).toBe(true);
    expect(cameraMove(LSC_CAMERA, "up")).toEqual({ "119": "0" });
    expect(cameraMove(LSC_CAMERA, "right")).toEqual({ "119": "2" });
    expect(cameraMove(LSC_CAMERA, "down")).toEqual({ "119": "4" });
    expect(cameraMove(LSC_CAMERA, "left")).toEqual({ "119": "6" });
    expect(cameraMove(LSC_CAMERA, "up-left")).toEqual({ "119": "7" });
    expect(cameraMove(LSC_CAMERA, "stop")).toEqual({ "116": true });
  });

  it("caméra fixe : refus", () => {
    expect(cameraHasPtz({ "105": false, "134": true })).toBe(false);
    expect(() => cameraMove({ "105": false, "134": true }, "left")).toThrow(/ne tourne pas/);
  });
});

describe("Glisser sur l'image", () => {
  it("traduit un glissement en durées de rotation, un axe après l'autre", () => {
    // Une demi-largeur d'image vers la droite, un quart de hauteur vers le bas
    expect(nudgePlan(0.5, -0.25)).toEqual([
      { direction: "right", ms: 2000 },
      { direction: "down", ms: 875 },
    ]);
    expect(nudgePlan(-0.1, 0)).toEqual([{ direction: "left", ms: 400 }]);
  });

  it("suit le réglage de la caméra, ne tourne jamais trop longtemps, ignore un frôlement", () => {
    expect(nudgePlan(0.5, 0, 0.5)).toEqual([{ direction: "right", ms: 1000 }]);
    expect(nudgePlan(2, 0, 3)).toEqual([{ direction: "right", ms: 5000 }]);
    expect(nudgePlan(0.01, -0.01)).toEqual([]);
  });
});
