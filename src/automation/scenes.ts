import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CommandService } from "../commands/service.js";
import type { HeatMode } from "../commands/types.js";
import type { Device } from "../devices.js";
import type { Room } from "../registry/repo.js";
import type { Store } from "../store/db.js";

/**
 * Scènes : une liste de réglages appliqués d'un coup. Chaque ligne vise toute la maison,
 * un étage, une pièce ou un appareil ; les lignes suivantes précisent les précédentes
 * (« tout à 10 °C, puis l'étage en hors-gel »). Viser des pièces plutôt que des appareils
 * rend la scène insensible au remplacement d'une vanne.
 */

export const SceneTarget = z.object({
  type: z.enum(["all", "floor", "room", "device"]),
  id: z.string().optional(),
});

export const HeatSetting = z.object({
  /** frost = hors-gel : 8 °C, ou le mode hors-gel du modèle s'il ne descend pas si bas. */
  preset: z.enum(["frost"]).optional(),
  mode: z.enum(["off", "heat", "eco", "boost"]).optional(),
  setpoint: z.number().min(4).max(30).optional(),
});

export const SceneAction = z.object({
  target: SceneTarget,
  heat: HeatSetting.optional(),
  power: z.boolean().optional(),
});
export type SceneAction = z.infer<typeof SceneAction>;

export const SceneInput = z.object({
  name: z.string().trim().min(1).max(60),
  icon: z.string().max(30).default("sparkles"),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6E56CF"),
  description: z.string().max(200).default(""),
  actions: z.array(SceneAction).min(1).max(50),
});
export type SceneInput = z.infer<typeof SceneInput>;

export interface Scene extends SceneInput {
  id: string;
  sort: number;
}

export const FROST_SETPOINT = 8;

export interface PlanItem {
  device: Device;
  mode?: HeatMode;
  setpoint?: number;
  frost?: boolean;
  power?: boolean;
}

const isHeating = (d: Device) => d.kind === "trv" || d.kind === "thermostat";

/**
 * Traduit une scène en réglages par appareil (la dernière ligne qui vise un appareil l'emporte).
 * « Toute la maison » laisse de côté les radiateurs des pièces qui ne suivent pas les modes de
 * la maison (chambres laissées en hors-gel) : pour les régler, il faut les viser par leur nom.
 * @param followsHouseMode la pièce suit-elle les modes de la maison ? (toutes par défaut)
 */
export function planScene(actions: SceneAction[], devices: Device[], rooms: Room[], followsHouseMode: (room: string) => boolean = () => true): PlanItem[] {
  const plan = new Map<string, PlanItem>();
  const floorOf = new Map(rooms.map((r) => [r.id, (r.floor ?? "").toLowerCase()]));
  for (const a of actions) {
    const targets = devices.filter((d) => {
      switch (a.target.type) {
        case "all":
          return !isHeating(d) || followsHouseMode(d.room);
        case "floor":
          return floorOf.get(d.room) === (a.target.id ?? "").toLowerCase();
        case "room":
          return d.room === a.target.id;
        case "device":
          return d.id === a.target.id;
      }
    });
    for (const d of targets) {
      const item = plan.get(d.id) ?? { device: d };
      if (a.heat && isHeating(d)) {
        if (a.heat.preset === "frost") Object.assign(item, { frost: true, mode: undefined, setpoint: undefined });
        else {
          item.frost = false;
          if (a.heat.mode) item.mode = a.heat.mode;
          if (a.heat.setpoint !== undefined) item.setpoint = a.heat.setpoint;
          if (a.heat.setpoint !== undefined && !a.heat.mode) item.mode = "heat";
        }
      }
      if (a.power !== undefined && (a.target.type === "device" || d.kind === "plug" || d.kind === "boiler-plug" || d.kind === "switch" || d.kind === "light")) {
        item.power = a.power;
      }
      if (item.mode || item.setpoint !== undefined || item.frost || item.power !== undefined) plan.set(d.id, item);
    }
  }
  return [...plan.values()];
}

const SEED: Array<SceneInput & { id: string }> = [
  {
    id: "confort",
    name: "Confort",
    icon: "sun",
    color: "#F4892F",
    description: "Pièces de vie à 19 °C",
    actions: [{ target: { type: "all" }, heat: { mode: "heat", setpoint: 19 } }],
  },
  {
    id: "eco",
    name: "Éco",
    icon: "leaf",
    color: "#30A46C",
    description: "Pièces de vie à 16 °C",
    actions: [{ target: { type: "all" }, heat: { mode: "heat", setpoint: 16 } }],
  },
  {
    id: "absence",
    name: "Absence",
    icon: "suitcase",
    color: "#3A82F7",
    description: "Toute la maison à 10 °C",
    actions: [{ target: { type: "all" }, heat: { mode: "heat", setpoint: 10 } }],
  },
  {
    id: "horsgel",
    name: "Hors-gel",
    icon: "snowflake",
    color: "#5AA9E6",
    description: "Toute la maison en hors-gel",
    actions: [{ target: { type: "all" }, heat: { preset: "frost" } }],
  },
];

export class SceneRepo {
  constructor(private readonly store: Store) {
    const n = (store.db.prepare("SELECT COUNT(*) AS n FROM scenes").get() as { n: number }).n;
    if (n === 0) SEED.forEach((s, i) => this.insert(s.id, s, i));
    // Anciennes descriptions des scènes de départ, si personne ne les a changées.
    for (const [id, old] of [["confort", "Toute la maison à 19 °C"], ["eco", "Toute la maison à 16 °C"]] as const) {
      store.db.prepare("UPDATE scenes SET description = ? WHERE id = ? AND description = ?").run(SEED.find((s) => s.id === id)!.description, id, old);
    }
  }

  private insert(id: string, s: SceneInput, sort: number) {
    const now = Date.now();
    this.store.db
      .prepare("INSERT INTO scenes (id, name, icon, color, description, actions_json, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, s.name, s.icon, s.color, s.description, JSON.stringify(s.actions), sort, now, now);
  }

  list(): Scene[] {
    const rows = this.store.db.prepare("SELECT * FROM scenes ORDER BY sort, name").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      icon: r.icon as string,
      color: r.color as string,
      description: r.description as string,
      actions: JSON.parse(r.actions_json as string) as SceneAction[],
      sort: r.sort as number,
    }));
  }

  get(id: string) {
    return this.list().find((s) => s.id === id);
  }

  create(input: unknown): Scene {
    const s = SceneInput.parse(input);
    const id = `${s.name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "scene"}-${randomUUID().slice(0, 4)}`;
    this.insert(id, s, this.list().length);
    return this.get(id)!;
  }

  update(id: string, input: unknown): Scene {
    if (!this.get(id)) throw Object.assign(new Error("Scène inconnue"), { status: 404 });
    const s = SceneInput.parse(input);
    this.store.db
      .prepare("UPDATE scenes SET name = ?, icon = ?, color = ?, description = ?, actions_json = ?, updated_at = ? WHERE id = ?")
      .run(s.name, s.icon, s.color, s.description, JSON.stringify(s.actions), Date.now(), id);
    return this.get(id)!;
  }

  remove(id: string) {
    this.store.db.prepare("DELETE FROM scenes WHERE id = ?").run(id);
  }
}

export interface SceneRun {
  scene: string;
  applied: Array<{ device: string; name: string; what: string }>;
  skipped: Array<{ device: string; name: string; reason: string }>;
  failed: Array<{ device: string; name: string; error: string }>;
}

/**
 * Applique une scène appareil par appareil, en respectant ce que chaque modèle accepte.
 * `followsHouseMode` est obligatoire : c'est ici, et pas dans les scènes enregistrées, que
 * « toute la maison » épargne les pièces qui ne suivent pas les modes (anciennes scènes comprises).
 */
export async function applyScene(scene: Scene, ctx: { devices: Device[]; rooms: Room[]; commands: CommandService; followsHouseMode: (room: string) => boolean; origin?: string }): Promise<SceneRun> {
  const plan = planScene(scene.actions, ctx.devices, ctx.rooms, ctx.followsHouseMode);
  const res = await ctx.commands.applyPlan(plan, `scène ${scene.name} · ${ctx.origin ?? "interface"}`);
  return { scene: scene.id, ...res };
}
