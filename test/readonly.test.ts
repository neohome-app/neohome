import { describe, expect, it } from "vitest";
import type { MqttClient } from "mqtt";
import { lockWrites, MqttWriteBlockedError } from "../src/mqtt/readonly.js";

describe("lockWrites", () => {
  it("refuse toute publication en mode écoute seule", async () => {
    let published = false;
    const fake = {
      publish: () => {
        published = true;
      },
      publishAsync: async () => {
        published = true;
      },
    } as unknown as MqttClient;

    lockWrites(fake);

    expect(() => fake.publish("zwave/11/37/0/targetValue/set", "false")).toThrow(MqttWriteBlockedError);
    await expect(fake.publishAsync("zwave/2/67/0/setpoint/1/set", "30")).rejects.toThrow(MqttWriteBlockedError);
    expect(published).toBe(false);
  });
});
