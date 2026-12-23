<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Braces, CalendarDays, Clock, Gauge, House, Sun, X, Zap } from "@lucide/svelte";
  import AddMenu from "./AddMenu.svelte";
  import ExprInput from "./ExprInput.svelte";
  import { DAYS, HOUSE_MODES, TEMPO, sourceLabel, type Catalog, type CatalogSource, type Condition, type HouseModeId } from "../lib/automation";

  /**
   * Les conditions d'un « si » : celles du scénario, ou celles d'un bloc « si » au milieu des actions.
   * Avec deux conditions ou plus : toutes (ET) ou au moins une (OU).
   */
  let { conditions = $bindable(), match = $bindable(), cat }: { conditions: Condition[]; match: "all" | "any"; cat: Catalog | null } = $props();

  const src = (deviceId: string): CatalogSource | undefined => cat?.sources.find((s) => s.deviceId === deviceId);
  const firstKey = (deviceId: string) => src(deviceId)?.keys[0]?.key ?? "temperature";
  function add(type: string) {
    const first = cat?.sources[0];
    if (type === "value") conditions.push({ type: "value", deviceId: first?.deviceId ?? "plug-chaudiere", key: first ? firstKey(first.deviceId) : "on", op: "=", value: false });
    else if (type === "time") conditions.push({ type: "time", after: "22:00", before: "06:00" });
    else if (type === "mode") conditions.push({ type: "mode", is: ["home"] });
    else if (type === "tempo") conditions.push({ type: "tempo", day: "tomorrow", colors: [3] });
    else if (type === "sun") conditions.push({ type: "sun", when: "night" });
    else if (type === "expr") conditions.push({ type: "expr", expr: "" });
    else conditions.push({ type: "days", days: [1, 2, 3, 4, 5] });
  }
  const toggleDay = (days: number[], d: number) => (days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort());
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  function coerce(v: string, deviceId: string, key: string): string | number | boolean {
    const k = src(deviceId)?.keys.find((x) => x.key === key);
    if (k?.type === "boolean") return v === "true";
    if (k?.type === "number" && v !== "" && !Number.isNaN(Number(v))) return Number(v);
    return v;
  }
  const items = [
    { id: "value", label: tr("Une valeur"), icon: Gauge },
    { id: "time", label: tr("Une plage horaire"), icon: Clock },
    { id: "days", label: tr("Certains jours"), icon: CalendarDays },
    { id: "mode", label: tr("Mode de la maison"), icon: House },
    { id: "sun", label: tr("Jour / nuit"), icon: Sun },
    { id: "tempo", label: tr("Couleur Tempo"), icon: Zap },
    { id: "expr", label: tr("Expression (expert)"), icon: Braces },
  ].map((i) => ({ ...i, tone: "var(--amber)" }));
</script>

<div class="conds">
  {#if conditions.length > 1}
    <div class="match" role="group" aria-label={tr("Combinaison des conditions")}>
      <button class="chip" aria-pressed={match === "all"} onclick={() => (match = "all")}>{tr("Toutes (ET)")}</button>
      <button class="chip" aria-pressed={match === "any"} onclick={() => (match = "any")}>{tr("Au moins une (OU)")}</button>
    </div>
  {/if}
  {#each conditions as c, i (i)}
    {#if i > 0}<span class="join">{match === "any" ? tr("ou") : tr("et")}</span>{/if}
    <div class="item">
      {#if c.type === "value"}
        <div class="fields">
          <label class="field"><span>{tr("Appareil")}</span><select class="input" bind:value={c.deviceId} onchange={() => (c.key = firstKey(c.deviceId))}>{#each cat?.sources ?? [] as s (s.deviceId)}<option value={s.deviceId}>{sourceLabel(s)}</option>{/each}</select></label>
          <label class="field"><span>{tr("Valeur")}</span><select class="input" bind:value={c.key}>{#each src(c.deviceId)?.keys ?? [] as k (k.key)}<option value={k.key}>{k.label}</option>{/each}</select></label>
          <label class="field"><span>{tr("Est")}</span><select class="input" bind:value={c.op}>{#each [["<", tr("inférieure à")], [">", tr("supérieure à")], ["=", tr("égale à")], ["!=", tr("différente de")]] as [o, l] (o)}<option value={o}>{l}</option>{/each}</select></label>
          <label class="field"><span>{tr("À")}</span>
            {#if src(c.deviceId)?.keys.find((k) => k.key === c.key)?.type === "boolean"}
              <select class="input" value={String(c.value)} onchange={(e) => (c.value = e.currentTarget.value === "true")}><option value="true">{tr("oui")}</option><option value="false">{tr("non")}</option></select>
            {:else}
              <input class="input" value={String(c.value)} onchange={(e) => (c.value = coerce(e.currentTarget.value, c.deviceId, c.key))} />
            {/if}
          </label>
        </div>
      {:else if c.type === "time"}
        <div class="fields"><label class="field"><span>{tr("Entre")}</span><input class="input" type="time" bind:value={c.after} /></label><label class="field"><span>{tr("Et")}</span><input class="input" type="time" bind:value={c.before} /></label></div>
      {:else if c.type === "mode"}
        <div class="field"><span>{tr("La maison est en")}</span><div class="days">{#each Object.entries(HOUSE_MODES) as [m, l] (m)}<button class="day" aria-pressed={c.is.includes(m as HouseModeId)} onclick={() => (c.is = toggle(c.is, m as HouseModeId))}>{l}</button>{/each}</div></div>
      {:else if c.type === "tempo"}
        <div class="fields">
          <label class="field"><span>{tr("Jour")}</span><select class="input" bind:value={c.day}><option value="today">{tr("Aujourd'hui")}</option><option value="tomorrow">{tr("Demain")}</option></select></label>
          <div class="field"><span>{tr("Est un jour")}</span><div class="days">{#each [1, 2, 3] as col (col)}<button class="day" aria-pressed={c.colors.includes(col as 1)} onclick={() => (c.colors = toggle(c.colors, col as 1 | 2 | 3))}>{TEMPO[col as 1]}</button>{/each}</div></div>
        </div>
      {:else if c.type === "expr"}
        <div class="field grow"><span>{tr("Expression (mode expert)")}</span><ExprInput bind:value={c.expr} {cat} /></div>
      {:else if c.type === "sun"}
        <div class="days"><button class="day" aria-pressed={c.when === "day"} onclick={() => (c.when = "day")}>{tr("Il fait jour")}</button><button class="day" aria-pressed={c.when === "night"} onclick={() => (c.when = "night")}>{tr("Il fait nuit")}</button></div>
      {:else}
        <div class="days">{#each DAYS as d, j (d)}<button class="day" aria-pressed={c.days.includes(j + 1)} onclick={() => (c.days = toggleDay(c.days, j + 1))}>{d}</button>{/each}</div>
      {/if}
      <button class="btn ghost small rm" onclick={() => conditions.splice(i, 1)} aria-label={tr("Retirer la condition")}><X /></button>
    </div>
  {/each}
  <div><AddMenu label={tr("Ajouter une condition")} {items} onpick={add} /></div>
</div>

<style>
  .conds {
    --kc: var(--amber);
    display: grid;
    gap: 8px;
  }
  .join {
    justify-self: start;
    font: 700 0.75rem var(--body);
    text-transform: uppercase;
    color: var(--kc);
    padding-left: 12px;
  }
  .match,
  .days {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .chip,
  .day {
    border: 1px solid var(--line-2);
    background: var(--panel);
    border-radius: 999px;
    padding: 6px 13px;
    font-weight: 700;
    cursor: pointer;
  }
  .chip[aria-pressed="true"],
  .day[aria-pressed="true"] {
    background: var(--kc);
    border-color: var(--kc);
    color: #fff;
  }
  .day {
    min-width: 48px;
  }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 10px;
    flex: 1;
  }
  .item {
    display: flex;
    gap: 8px;
    align-items: flex-end;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: var(--r-m);
    background: var(--panel-2);
  }
  .grow {
    flex: 1;
  }
  .rm {
    flex: none;
  }
</style>
