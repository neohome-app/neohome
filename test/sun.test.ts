import { describe, expect, it } from "vitest";
import { sunTimes } from "../src/weather/sun.js";

const paris = (t: number) => new Date(t).toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });

describe("soleil à La Grange", () => {
  it("lever et coucher plausibles été / hiver", () => {
    const juin = sunTimes(Date.UTC(2026, 5, 21, 12), 44.9, 2.75)!;
    const dec = sunTimes(Date.UTC(2026, 11, 21, 12), 44.9, 2.75)!;
    expect(paris(juin.sunrise)).toMatch(/^0[56]:/);
    expect(paris(juin.sunset)).toMatch(/^21:/);
    expect(paris(dec.sunrise)).toMatch(/^08:/);
    expect(paris(dec.sunset)).toMatch(/^17:/);
  });
});
