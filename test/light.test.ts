import { describe, expect, it } from "vitest";
import { AutoAction } from "../src/automation/engine.js";
import { LightBody } from "../src/http/server.js";
import { kelvinToCss, lightActionText, lightState, lightSummary, nameOfColor, nameOfWhite, whitesFor } from "../web/src/lib/light.js";

describe("lumières : ce que le site affiche", () => {
  it("état lu dans les relevés", () => {
    expect(lightState({ on: true, brightness: 40, color: "#ff7a00", colorTemp: 2700, lightMode: "color" })).toMatchObject({ on: true, brightness: 40, mode: "color", color: "#ff7a00", css: "#ff7a00" });
    expect(lightState({ on: true, brightness: 80, colorTemp: 2700, lightMode: "white" })).toMatchObject({ mode: "white", kelvin: 2700 });
    // Sans mode annoncé (autre protocole) : le blanc s'il y en a un, sinon la couleur.
    expect(lightState({ on: true, color: "#0050ff" }).mode).toBe("color");
    expect(lightState({}).on).toBeNull();
  });
  it("résumé en une ligne", () => {
    expect(lightSummary({ on: true, brightness: 40, color: "#ff7a00", lightMode: "color" })).toBe("Allumée · 40 % · Orange");
    expect(lightSummary({ on: true, brightness: 80, colorTemp: 2700, lightMode: "white" })).toBe("Allumée · 80 % · Chaud");
    expect(lightSummary({ on: true, brightness: 100, lightMode: "scene" })).toBe("Allumée · 100 % · Scène");
    expect(lightSummary({ on: false, brightness: 40 })).toBe("Éteinte");
    expect(lightSummary({})).toBe("État inconnu");
  });
  it("blancs proposés selon la plage de l'appareil", () => {
    expect(whitesFor(undefined)).toEqual([]);
    expect(whitesFor({ min: 2200, max: 6500 }).map((w) => w.kelvin)).toEqual([2200, 2700, 3400, 4200, 5200, 6500]);
    expect(whitesFor({ min: 2700, max: 5000 }).map((w) => w.kelvin)).toEqual([2700, 3400, 4200, 5000]);
    expect(whitesFor({ min: 2700, max: 6500 }).map((w) => w.label)).toEqual(["Chaud", "Doux", "Neutre", "Jour", "Froid"]);
  });
  it("noms et teintes d'écran", () => {
    expect(nameOfWhite(2800)).toBe("Chaud");
    expect(nameOfColor("#fe0505")).toBe("Rouge");
    expect(nameOfColor("#ffffff")).toBe("Blanc");
    expect(kelvinToCss(2200)).toMatch(/^rgb\(255 \d+ \d+\)$/);
    expect(kelvinToCss(6600)).toMatch(/^rgb\(\d+ \d+ 255\)$/);
    expect(lightActionText({ on: false })).toBe("éteindre");
    expect(lightActionText({ brightness: 30, color: "#0050ff" })).toBe("30 % · bleu");
  });
});

describe("lumières : ce que le serveur accepte", () => {
  it("corps de la commande", () => {
    expect(LightBody.parse({ brightness: 40, color: "#FF7A00" })).toEqual({ brightness: 40, color: "#FF7A00" });
    expect(() => LightBody.parse({ brightness: 140 })).toThrow();
    expect(() => LightBody.parse({ color: "orange" })).toThrow();
    expect(() => LightBody.parse({ rainbow: true })).toThrow();
  });
  it("action de scénario", () => {
    expect(AutoAction.parse({ type: "light", deviceId: "lampadaire", brightness: 40, color: "#ff7a00" })).toMatchObject({ type: "light", brightness: 40 });
    expect(() => AutoAction.parse({ type: "light", deviceId: "lampadaire", kelvin: 200 })).toThrow();
  });
});
