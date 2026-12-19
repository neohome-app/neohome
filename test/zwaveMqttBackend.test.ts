import { describe, expect, it, vi } from "vitest";
import { ZwaveMqttBackend } from "../src/commands/zwaveMqttBackend.js";
import type { ZwaveAdmin } from "../src/zwave/admin.js";

const plug = { id: "prise-pc", name: "Prise PC", kind: "plug", room: "salon", integration: "zwave", externalId: "20", nodeId: 20, critical: false } as never;

describe("prises Z-Wave incluses depuis NeoHome", () => {
  it("marche / arrêt : écrit targetValue du Binary Switch (CC 37)", async () => {
    const writeValue = vi.fn(async () => {});
    const b = new ZwaveMqttBackend({ writeValue } as unknown as ZwaveAdmin);
    expect(await b.actionsFor(plug)).toEqual({ power: true });
    await b.send(plug, { action: "power", value: false });
    expect(writeValue).toHaveBeenCalledWith(20, 37, "targetValue", false);
  });
  it("refuse une consigne (pas un radiateur)", async () => {
    const b = new ZwaveMqttBackend({ writeValue: vi.fn() } as unknown as ZwaveAdmin);
    await expect(b.send(plug, { action: "setpoint", value: 20 })).rejects.toThrow(/marche/);
  });
});
