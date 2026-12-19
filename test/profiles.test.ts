import { describe, expect, it } from "vitest";
import { profileFor } from "../src/profiles.js";

describe("profils de vannes", () => {
  it("reconnaît les modèles et ignore ce qui n'est pas une vanne", () => {
    expect(profileFor({ kind: "trv", model: "Fibaro Heat Controller + capteur de température" })?.id).toBe("fibaro-fgt001");
    expect(profileFor({ kind: "trv", model: "Eurotronic Spirit" })?.id).toBe("spirit");
    expect(profileFor({ kind: "trv" })?.id).toBe("generic");
    expect(profileFor({ kind: "boiler-plug", model: "Fibaro Wall Plug" })).toBeNull();
  });
  it("Fibaro : 10-30 °C, confort / hors-gel, capteur séparé", () => {
    const p = profileFor({ kind: "trv", model: "fibaro" })!;
    expect(p.setpoint).toEqual({ min: 10, max: 30, step: 0.5 });
    expect(p.modes).toEqual(["heat", "off"]);
    expect(p.externalSensor).toBe(true);
    expect(p.modeLabels.off).toBe("Hors-gel");
  });
});
