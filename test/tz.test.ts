import { afterEach, describe, expect, it } from "vitest";
import { houseTz, resetHouseTz, setHouseTz, tzFormat, validTz } from "../src/tz.js";

describe("fuseau horaire de la maison", () => {
  afterEach(() => resetHouseTz());

  it("reconnaît les vrais fuseaux, refuse le reste", () => {
    expect(validTz("Europe/Paris")).toBe(true);
    expect(validTz("America/Sao_Paulo")).toBe(true);
    expect(validTz("Mars/Olympus")).toBe(false);
    expect(validTz("GMT")).toBe(false);
    expect(validTz("")).toBe(false);
    expect(validTz(null)).toBe(false);
  });

  it("le fuseau appris de la météo l'emporte, et les formats suivent", () => {
    const t = Date.UTC(2026, 11, 14, 12, 0); // 14/12, 12 h UTC
    setHouseTz("Europe/Paris");
    expect(houseTz()).toBe("Europe/Paris");
    expect(tzFormat("en-GB", { hour: "2-digit", hourCycle: "h23" }).format(t)).toBe("13");
    expect(setHouseTz("America/Sao_Paulo")).toBe(true);
    expect(setHouseTz("America/Sao_Paulo")).toBe(false);
    expect(tzFormat("en-GB", { hour: "2-digit", hourCycle: "h23" }).format(t)).toBe("09");
    // Un fuseau inconnu ne remplace pas le bon.
    expect(setHouseTz("Mars/Olympus")).toBe(false);
    expect(houseTz()).toBe("America/Sao_Paulo");
  });

  it("sans fuseau appris : un vrai fuseau, jamais l'UTC nu d'un conteneur", () => {
    expect(validTz(houseTz())).toBe(true);
    expect(["UTC", "Etc/UTC"]).not.toContain(houseTz());
  });
});

describe("le fuseau appris atteint les consommateurs", () => {
  afterEach(() => resetHouseTz());

  it("les dates (clé de jour chaudière) suivent le fuseau de la maison", async () => {
    const { dayKey } = await import("../src/energy/boiler.js");
    const t = Date.UTC(2026, 11, 14, 2, 0); // 14/12 02:00 UTC
    setHouseTz("Europe/Paris");
    expect(dayKey(t)).toBe("2026-12-14"); // 03:00 à Paris → le 14
    setHouseTz("America/Sao_Paulo");
    expect(dayKey(t)).toBe("2026-12-13"); // 23:00 la veille à São Paulo → le 13
  });

  it("une prévision apprend le fuseau de l'adresse de la maison", async () => {
    const { fetchForecast } = await import("../src/weather/openmeteo.js");
    setHouseTz("Europe/Paris");
    const fake = async () => ({ ok: true, status: 200, json: async () => ({ timezone: "America/Sao_Paulo", current: { temperature_2m: 25 } }) });
    await fetchForecast({ latitude: -23.55, longitude: -46.63 }, fake, Date.UTC(2026, 11, 14, 2, 0));
    expect(houseTz()).toBe("America/Sao_Paulo");
  });
});
