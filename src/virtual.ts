import { z } from "zod";
import type { Action, ActionSet, CommandBackend } from "./commands/types.js";
import type { Device } from "./devices.js";
import { ExprError, parse, refsOf, run, type ExprContext, type Value } from "./expr.js";
import type { Ingest } from "./ingest.js";
import type { DeviceRepo } from "./registry/repo.js";
import type { Store } from "./store/db.js";

/**
 * Appareils virtuels : des appareils sans matériel.
 * - « calcul » : une valeur calculée par une expression (moyenne de l'étage, écart dedans / dehors…) ;
 * - « interrupteur » : un oui / non qu'on bascule à la main ou par scénario (mode invités, vacances…).
 * Ils ont un historique, s'utilisent dans les scénarios et s'affichent comme les autres.
 */

export const VirtualInput = z.discriminatedUnion("type", [
  z.object({ type: z.literal("calc"), name: z.string().trim().min(1).max(60), room: z.string().min(1), expr: z.string().trim().min(1).max(1000), unit: z.string().max(10).default(""), label: z.string().max(40).default("Valeur") }),
  z.object({ type: z.literal("switch"), name: z.string().trim().min(1).max(60), room: z.string().min(1) }),
]);
export type VirtualInput = z.infer<typeof VirtualInput>;
export type VirtualDef = VirtualInput & { id: string };

export function exprContext(store: Store, now = () => Date.now()): ExprContext {
  return {
    read: (d, k) => store.readingsFor(d).find((r) => r.key === k)?.value,
    before: (d, k, m) => store.lastPointBefore(d, k, now() - m * 60e3)?.[1] ?? null,
    age: (d, k) => {
      const r = store.readingsFor(d).find((x) => x.key === k);
      return r ? Math.round((now() - r.time) / 60e3) : null;
    },
  };
}

export class VirtualService implements CommandBackend {
  readonly id = "virtual";
  private timer: NodeJS.Timeout | null = null;
  private last = new Map<string, { v: Value; at: number }>();

  constructor(
    private readonly store: Store,
    private readonly repo: DeviceRepo,
    private readonly ingest: Ingest,
    private readonly now: () => number = () => Date.now(),
  ) {}

  defs(): VirtualDef[] {
    return this.store.setting<VirtualDef[]>("virtual.defs", []).filter((d) => this.repo.get(d.id));
  }
  private save(list: VirtualDef[]) {
    this.store.setSetting("virtual.defs", list);
  }

  /** Libellé et unité affichés pour l'appareil virtuel. */
  private describe(d: VirtualDef) {
    const ref = { valueId: { commandClass: 0, endpoint: 0, property: "virtual" } };
    this.store.saveEntities(
      d.id,
      d.type === "switch"
        ? [{ key: "on", label: "Activé", category: "primary", enabled: true, writable: true, type: "boolean", ref }]
        : [{ key: "value", label: d.label || "Valeur", category: "primary", enabled: true, writable: false, type: "number", unit: d.unit || undefined, ref }],
      false,
    );
  }

  /** Teste une expression sans rien enregistrer. */
  test(expr: string): { ok: true; value: Value; refs: Array<{ device: string; key: string; value: unknown }> } | { ok: false; error: string } {
    try {
      const node = parse(expr);
      const ctx = exprContext(this.store, this.now);
      return { ok: true, value: run(expr, ctx), refs: refsOf(node).map((r) => ({ ...r, value: ctx.read(r.device, r.key) ?? null })) };
    } catch (err) {
      return { ok: false, error: err instanceof ExprError ? err.message : (err as Error).message };
    }
  }

  create(input: unknown): Device {
    const v = VirtualInput.parse(input);
    if (v.type === "calc") parse(v.expr); // erreur claire tout de suite
    const device = this.repo.add({ name: v.name, kind: v.type === "switch" ? "switch" : "sensor", room: v.room, integration: "virtual", externalId: null, model: v.type === "switch" ? "Interrupteur virtuel" : "Calcul" });
    const def = { ...v, id: device.id };
    this.save([...this.defs(), def]);
    this.describe(def);
    if (v.type === "switch") this.ingest.recordReading(device.id, "on", false, this.now(), "virtual");
    else this.compute(true);
    return device;
  }

  update(id: string, input: unknown): VirtualDef {
    const v = VirtualInput.parse(input);
    if (v.type === "calc") parse(v.expr);
    const list = this.defs();
    const i = list.findIndex((d) => d.id === id);
    if (i < 0) throw Object.assign(new Error("Appareil virtuel inconnu"), { status: 404 });
    list[i] = { ...v, id };
    this.save(list);
    this.describe(list[i]!);
    this.repo.update(id, { name: v.name, room: v.room });
    this.last.delete(id);
    this.compute(true);
    return list[i]!;
  }

  remove(id: string) {
    this.save(this.defs().filter((d) => d.id !== id));
    this.repo.remove(id);
  }

  /** Recalcule les appareils « calcul » ; n'enregistre que les changements (et un point par quart d'heure). */
  compute(force = false) {
    const ctx = exprContext(this.store, this.now);
    const now = this.now();
    for (const d of this.defs()) {
      if (d.type !== "calc") continue;
      let v: Value;
      try {
        v = run(d.expr, ctx);
      } catch {
        v = null;
      }
      if (typeof v === "number") v = Math.round(v * 100) / 100;
      const prev = this.last.get(d.id);
      if (!force && prev && prev.v === v && now - prev.at < 15 * 60e3) continue;
      if (v === null) continue;
      this.last.set(d.id, { v, at: now });
      this.ingest.recordReading(d.id, "value", v, now, "virtual");
    }
  }

  start() {
    this.compute(true);
    this.timer = setInterval(() => this.compute(), 30_000);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /* ---- Moteur de commandes : les interrupteurs virtuels se pilotent comme une prise ---- */
  async actionsFor(device: Device): Promise<ActionSet> {
    return this.defs().find((d) => d.id === device.id)?.type === "switch" ? { power: true } : {};
  }
  async send(device: Device, action: Action): Promise<void> {
    if (action.action !== "power") throw new Error("Un interrupteur virtuel ne fait que oui / non");
    this.ingest.recordReading(device.id, "on", action.value, this.now(), "virtual");
  }
}
