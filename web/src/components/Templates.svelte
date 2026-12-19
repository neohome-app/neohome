<script lang="ts">
  import { tr } from "../lib/i18n";
  import { BatteryWarning, Snowflake, Sun, Zap } from "@lucide/svelte";
  import { post } from "../lib/api";
  import type { Catalog } from "../lib/automation";
  import { toast } from "../lib/state.svelte";

  /** Modèles prêts à cocher : construits à partir des appareils de la maison, puis modifiables. */
  let { cat, onadded }: { cat: Catalog | null; onadded: () => void } = $props();
  let busy = $state<string | null>(null);

  const heaters = $derived((cat?.sources ?? []).filter((s) => s.actions.setpoint && s.keys.some((k) => k.key === "temperature")));
  const withBattery = $derived((cat?.sources ?? []).filter((s) => s.keys.some((k) => k.key === "battery")));
  const refs = (list: typeof heaters, key: string) => list.map((s) => `{${s.deviceId}.${key}}`).join(", ");

  type T = { id: string; icon: typeof Snowflake; title: string; text: string; build: () => Promise<unknown> };
  const TEMPLATES: T[] = [
    {
      id: "gel",
      icon: Snowflake,
      title: tr("Hors-gel garanti"),
      text: tr("Chaque heure la nuit, si une pièce descend sous 6 °C : maison en Hors-gel et alerte."),
      build: async () => {
        if (!heaters.length) throw new Error(tr("Aucun radiateur avec température"));
        const v = await post<{ id: string }>("/api/virtual", { type: "calc", name: tr("Pièce la plus froide"), room: cat!.rooms[0]!.id, expr: `min(${refs(heaters, "temperature")})`, unit: "°C", label: tr("Température la plus basse") });
        return post("/api/automations", {
          name: tr("Hors-gel garanti"),
          description: tr("Créé depuis un modèle."),
          trigger: { type: "threshold", deviceId: v.id, key: "value", op: "below", value: 6, hysteresis: 1 },
          actions: [{ type: "mode", mode: "frost" }, { type: "notify", message: tr("Une pièce est descendue à {value} °C : maison passée en Hors-gel.") }],
          cooldownMinutes: 120,
        });
      },
    },
    {
      id: "piles",
      icon: BatteryWarning,
      title: tr("Piles à surveiller"),
      text: tr("Chaque vendredi à 18 h, une alerte si une pile passe sous 20 % (pour en apporter le week-end)."),
      build: async () => {
        if (!withBattery.length) throw new Error(tr("Aucun appareil à pile"));
        return post("/api/automations", {
          name: tr("Piles à surveiller"),
          description: tr("Créé depuis un modèle."),
          trigger: { type: "time", at: "18:00", days: [5] },
          conditions: [{ type: "expr", expr: `min(${refs(withBattery, "battery")}) < 20` }],
          actions: [{ type: "notify", message: tr("Une pile est sous 20 % : voir la page Santé pour la liste.") }],
          cooldownMinutes: 60,
        });
      },
    },
    {
      id: "rouge",
      icon: Zap,
      title: tr("Jour rouge Tempo"),
      text: tr("La veille d'un jour rouge à 20 h : une alerte, pour décaler machines et recharge."),
      build: () =>
        post("/api/automations", {
          name: tr("Jour rouge demain"),
          description: tr("Créé depuis un modèle. Utile si tu passes en Tempo."),
          trigger: { type: "tempo", colors: [3], at: "20:00" },
          actions: [{ type: "notify", message: tr("Demain est un jour Tempo {value} : évite machines et recharge de 6 h à 22 h.") }],
          cooldownMinutes: 60,
        }),
    },
    {
      id: "nuit",
      icon: Sun,
      title: tr("Nuit tombée, maison vide"),
      text: tr("Au coucher du soleil, si la maison est en Absent : passage en Hors-gel pour la nuit."),
      build: () =>
        post("/api/automations", {
          name: tr("Nuit, maison vide"),
          description: tr("Créé depuis un modèle."),
          trigger: { type: "sun", event: "sunset", offset: 0 },
          conditions: [{ type: "mode", is: ["away"] }],
          actions: [{ type: "mode", mode: "frost" }],
          cooldownMinutes: 60,
        }),
    },
  ];

  async function add(t: T) {
    busy = t.id;
    try {
      await t.build();
      toast(tr("« {title} » ajouté : tu peux l'ajuster dans la liste", { title: t.title }), "ok", 6000);
      onadded();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = null;
    }
  }
</script>

<div class="tpls">
  {#each TEMPLATES as t (t.id)}
    <div class="panel tpl">
      <span class="ic"><t.icon size={20} /></span>
      <div class="grow"><b>{t.title}</b><p>{t.text}</p></div>
      <button class="btn small" disabled={busy !== null || !cat} onclick={() => add(t)}>{busy === t.id ? "…" : tr("Ajouter")}</button>
    </div>
  {/each}
</div>

<style>
  .tpls {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 12px;
  }
  .tpl {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 14px 16px;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 12px;
    background: var(--bg-2);
    color: var(--ink-2);
    flex: none;
  }
  .grow {
    flex: 1;
  }
  p {
    margin: 4px 0 0;
    color: var(--ink-2);
    font-size: 0.88rem;
  }
</style>
