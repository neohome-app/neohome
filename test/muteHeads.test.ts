import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRegistry } from "../src/devices.js";
import { ASK_EVERY_MS, MUTE_AFTER_MS, muteHeads } from "../src/zwave/muteHeads.js";

const devices = parseRegistry(readFileSync(new URL("./fixtures/devices.yaml", import.meta.url), "utf8")).devices;
const T0 = 1_800_000_000_000;

describe("relance de la température des têtes Fibaro", () => {
  it("ne retient que les têtes Fibaro dont la température date", () => {
    // Toutes les têtes muettes depuis 3 h : seules les Fibaro (Lucas, Léa) sont relues, pas les Spirit.
    const out = muteHeads(devices, () => T0 - 3 * 3_600_000, new Map(), T0);
    expect(out.map((d) => d.id).sort()).toEqual(["trv-chambre-lea", "trv-chambre-lucas"]);
  });

  it("laisse tranquille une tête qui vient d'envoyer sa température", () => {
    const at = (id: string) => (id === "trv-chambre-lucas" ? T0 - 60_000 : T0 - MUTE_AFTER_MS - 1);
    const out = muteHeads(devices, (d) => at(d.id), new Map(), T0);
    expect(out.map((d) => d.id)).toEqual(["trv-chambre-lea"]);
  });

  it("ne redemande pas avant 10 min à une tête qui ne répond pas", () => {
    const asked = new Map<string, number>();
    const stale = () => T0 - 5 * 3_600_000;
    expect(muteHeads(devices, stale, asked, T0)).toHaveLength(2);
    expect(muteHeads(devices, stale, asked, T0 + 2 * 60_000)).toHaveLength(0);
    expect(muteHeads(devices, stale, asked, T0 + ASK_EVERY_MS - 1)).toHaveLength(0);
    expect(muteHeads(devices, stale, asked, T0 + ASK_EVERY_MS)).toHaveLength(2);
  });

  it("n'interroge pas une tête qui n'a encore jamais donné de température", () => {
    expect(muteHeads(devices, () => undefined, new Map(), T0)).toHaveLength(0);
  });
});
