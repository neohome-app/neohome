import { describe, expect, it } from "vitest";
import { parseZwaveTopic, parseNodeRef } from "../src/zwave/parse.js";

const T = 1_700_000_000_000;

describe("parseNodeRef", () => {
  it("reconnaît nodeID_12 et 12", () => {
    expect(parseNodeRef("nodeID_12")).toBe(12);
    expect(parseNodeRef("12")).toBe(12);
    expect(parseNodeRef("radiateur_cuisine")).toBeNull();
  });
});

describe("parseZwaveTopic", () => {
  it("parse une température de vanne (CC numérique, nodeID_x)", () => {
    const msg = parseZwaveTopic("zwave", "zwave/nodeID_2/49/0/Air_temperature", '{"time":123,"value":19.5}', T);
    expect(msg).toMatchObject({
      kind: "value",
      nodeId: 2,
      commandClass: 49,
      endpoint: 0,
      property: "Air_temperature",
      propertyKey: null,
      value: 19.5,
      time: 123,
    });
  });

  it("parse une consigne avec propertyKey (CC nommé, location)", () => {
    const msg = parseZwaveTopic("zwave", "zwave/cuisine/2/thermostat_setpoint/0/setpoint/1", '{"value":20}', T);
    expect(msg).toMatchObject({ kind: "value", nodeId: 2, commandClass: 67, property: "setpoint", propertyKey: "1" });
    expect(msg?.time).toBe(T);
  });

  it("accepte une valeur brute non JSON", () => {
    const msg = parseZwaveTopic("zwave", "zwave/11/37/0/currentValue", "true", T);
    expect(msg).toMatchObject({ commandClass: 37, value: true });
  });

  it("parse le statut d'un nœud", () => {
    const msg = parseZwaveTopic("zwave", "zwave/nodeID_6/status", '{"time":5,"value":true,"status":"Alive"}', T);
    expect(msg).toMatchObject({ kind: "status", nodeId: 6, status: "Alive", time: 5 });
  });

  it("ignore les topics internes de la passerelle et hors préfixe", () => {
    expect(parseZwaveTopic("zwave", "zwave/_CLIENTS/ZWAVE_GATEWAY-x/status", "true", T)).toBeNull();
    expect(parseZwaveTopic("zwave", "autre/cmd/value/12", "1", T)).toBeNull();
    expect(parseZwaveTopic("zwave", "zwavefoo/2/49/0/x", "1", T)).toBeNull();
  });

  it("garde le nodeRef quand les noms de nœuds sont activés", () => {
    const msg = parseZwaveTopic("zwave", "zwave/radiateur_cuisine/49/0/Air_temperature", '{"value":18}', T);
    expect(msg).toMatchObject({ kind: "value", nodeId: null, nodeRef: "radiateur_cuisine" });
  });
});
