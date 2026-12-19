import { describe, expect, it } from "vitest";
import { ADMIN_APIS, ZwaveAdmin, type AdminTransport } from "../src/zwave/admin.js";

const BASE = "zwave/_CLIENTS/ZWAVE_GATEWAY-zwave-js-ui/api/";

/** Faux Z-Wave JS UI : répond aux appels de l'API MQTT. */
function fakeGateway() {
  const published: Array<{ fn: string; args: unknown[] }> = [];
  let handler: (t: string, p: Buffer) => void = () => {};
  const state = { nodes: [1, 2, 15, 17], waitingGrant: false, waitingDsk: false, alive: new Set([1, 2]) };
  const respond = (fn: string, body: object) => setTimeout(() => handler(BASE + fn, Buffer.from(JSON.stringify(body))), 1);
  const transport: AdminTransport = {
    connected: true,
    onMessage: (h) => (handler = h),
    publish(topic, payload) {
      expect(topic.startsWith(BASE) && topic.endsWith("/set")).toBe(true);
      const fn = topic.slice(BASE.length, -4);
      const { args } = JSON.parse(payload) as { args: unknown[] };
      published.push({ fn, args });
      switch (fn) {
        case "getNodes":
          return respond(fn, { success: true, result: state.nodes.map((id) => ({ id, status: state.alive.has(id) ? "Alive" : "Dead", interviewStage: "Complete", isListening: id < 3, isControllerNode: id === 1 })) });
        case "grantSecurityClasses":
          if (!state.waitingGrant) return respond(fn, { success: false, message: "No inclusion process started" });
          state.waitingGrant = false;
          state.waitingDsk = true;
          return respond(fn, { success: true });
        case "validateDSK":
          if (!state.waitingDsk) return respond(fn, { success: false, message: "No inclusion process started" });
          state.waitingDsk = false;
          return respond(fn, { success: true });
        case "pingNode":
          return respond(fn, { success: true, result: state.alive.has(args[0] as number) });
        case "removeFailedNode":
          state.nodes = state.nodes.filter((n) => n !== args[0]);
          return respond(fn, { success: true });
        default:
          return respond(fn, { success: true });
      }
    },
  };
  return { transport, published, state, emit: (t: string, p: object) => handler(t, Buffer.from(JSON.stringify(p))) };
}

function setup(enabled = true) {
  const gw = fakeGateway();
  const logged: Array<{ action: string; status: string; node?: number }> = [];
  const admin = new ZwaveAdmin(gw.transport, { prefix: "zwave", gateway: "ZWAVE_GATEWAY-zwave-js-ui", enabled, pollMs: 5, timeoutMs: 200, slowTimeoutMs: 200, log: (e) => logged.push(e) });
  return { ...gw, admin, logged };
}

describe("administration Z-Wave", () => {
  it("n'accepte que la liste blanche et respecte l'interrupteur", async () => {
    const { admin, published } = setup();
    // @ts-expect-error : ordre volontairement hors liste
    await expect(admin.call("hardReset")).rejects.toThrow(/non autorisé/);
    expect(published).toEqual([]);
    expect(ADMIN_APIS).not.toContain("hardReset");

    const off = setup(false);
    await expect(off.admin.ping(15)).rejects.toThrow(/désactivée/);
    expect(off.published).toEqual([]);
    expect(off.logged[0]).toMatchObject({ action: "pingNode", status: "refused" });
  });

  it("ping : vivant / sans réponse, journalisé", async () => {
    const { admin, logged } = setup();
    expect(await admin.ping(2)).toBe(true);
    expect(await admin.ping(15)).toBe(false);
    expect(logged.map((l) => [l.action, l.node, l.status])).toEqual([["pingNode", 2, "ok"], ["pingNode", 15, "ok"]]);
    await expect(admin.ping(1)).rejects.toThrow(/invalide/);
  });

  it("résume les nœuds du contrôleur", async () => {
    const { admin } = setup();
    const nodes = await admin.nodes();
    expect(nodes.map((n) => [n.id, n.status, n.battery, n.controller])).toEqual([[1, "Alive", false, true], [2, "Alive", false, false], [15, "Dead", true, false], [17, "Dead", true, false]]);
  });

  it("inclusion S2 : accorde les clés, envoie le code, repère le nouveau nœud", async () => {
    const { admin, published, state } = setup();
    await admin.startInclusion("12345");
    expect(published.find((p) => p.fn === "startInclusion")?.args).toEqual([0, {}]);
    expect(admin.state().session.pin).toBe("•••••"); // le code n'est jamais renvoyé en clair

    // L'appareil répond au triple-clic : nouveau nœud, puis demande des clés S2.
    state.nodes.push(18);
    state.waitingGrant = true;
    for (let i = 0; i < 4 && admin.session.phase !== "idle"; i++) await admin.tick();

    expect(admin.session).toMatchObject({ phase: "idle", granted: true, dskValidated: true, added: [18] });
    expect(published.find((p) => p.fn === "validateDSK")?.args).toEqual(["12345"]);
    expect(published.find((p) => p.fn === "grantSecurityClasses")?.args).toEqual([{ securityClasses: [0, 1, 2, 7], clientSideAuth: false }]);
    // zwave-js a déjà refermé l'inclusion : on ne renvoie pas d'arrêt pendant la négociation.
    expect(published.some((p) => p.fn === "stopInclusion")).toBe(false);
    admin.close();
  });

  it("inclusion : refuse un code qui n'a pas 5 chiffres, arrêt manuel", async () => {
    const { admin, published } = setup();
    await expect(admin.startInclusion("123")).rejects.toThrow(/5 chiffres/);
    await admin.startInclusion(null);
    await expect(admin.startExclusion()).rejects.toThrow(/déjà en cours/);
    await admin.stop();
    expect(admin.session.phase).toBe("idle");
    expect(published.some((p) => p.fn === "stopInclusion")).toBe(true);
  });

  it("exclusion : repère le nœud retiré (événement contrôleur)", async () => {
    const { admin, emit } = setup();
    await admin.startExclusion();
    emit("zwave/_EVENTS/ZWAVE_GATEWAY-zwave-js-ui/controller/node removed", { data: [{ id: 17 }] });
    await admin.tick();
    expect(admin.session).toMatchObject({ phase: "idle", removed: [17] });
    admin.close();
  });

  it("retrait d'un nœud mort", async () => {
    const { admin, state } = setup();
    await admin.removeFailed(13);
    expect(admin.session.removed).toEqual([13]);
    expect(state.nodes).not.toContain(13);
  });

  it("délai de réponse dépassé", async () => {
    const gw = fakeGateway();
    gw.transport.publish = () => {}; // passerelle muette
    const admin = new ZwaveAdmin(gw.transport, { prefix: "zwave", gateway: "ZWAVE_GATEWAY-zwave-js-ui", enabled: true, timeoutMs: 20, slowTimeoutMs: 20 });
    await expect(admin.ping(15)).rejects.toThrow(/Pas de réponse/);
  });
});
