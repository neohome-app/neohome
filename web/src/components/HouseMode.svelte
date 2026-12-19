<script lang="ts">
  import { tr } from "../lib/i18n";
  import { DoorOpen, Flame, House, PlaneLanding, Snowflake } from "@lucide/svelte";
  import Sheet from "./Sheet.svelte";
  import { get, put } from "../lib/api";
  import { countdown, localParts, MODE_LABELS, when, type HouseMode, type Overview } from "../lib/heating";
  import { app, toast } from "../lib/state.svelte";

  let { compact = false }: { compact?: boolean } = $props();
  let mode = $state<HouseMode | null>(null);
  let busy = $state(false);
  let arrivalOpen = $state(false);
  let form = $state({ from: "frost" as "away" | "frost", date: "", time: "18:00", preheat: 4 });
  // Le compte à rebours avance tout seul, sans attendre un rafraîchissement des données.
  let now = $state(Date.now());
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 20_000);
    return () => clearInterval(id);
  });
  const formAt = $derived(form.date && form.time ? new Date(`${form.date}T${form.time}:00`).getTime() : NaN);

  async function load() {
    try {
      mode = (await get<Overview>("/api/heating")).mode;
    } catch {
      /* planning indisponible */
    }
  }
  $effect(() => {
    void app.tick;
    void load();
  });

  async function set(body: Record<string, unknown>, ok: string): Promise<boolean> {
    busy = true;
    try {
      await put("/api/heating/mode", body);
      toast(ok, "ok", 6000);
      await load();
      now = Date.now();
      return true;
    } catch (e) {
      toast((e as Error).message, "error", 7000);
      return false;
    } finally {
      busy = false;
    }
  }
  const choose = (m: "home" | "away" | "frost") =>
    set({ mode: m, arrival: null }, m === "home" ? tr("Mode Présent : chaque pièce reprend son planning") : m === "away" ? tr("Mode Absent : toutes les pièces en Éco") : tr("Mode Hors-gel : toute la maison protégée du gel"));

  function openArrival() {
    const from = mode?.mode === "away" ? "away" : "frost";
    const preheat = Math.round((mode?.preheatMinutes ?? 240) / 30) / 2;
    // Une arrivée déjà programmée se rouvre telle qu'elle est, pas avec les valeurs par défaut.
    form = mode?.arrival ? { from, ...localParts(mode.arrival), preheat } : { from, date: localParts(Date.now() + 864e5).date, time: "18:00", preheat };
    arrivalOpen = true;
  }
  async function saveArrival() {
    const edit = mode?.arrival != null;
    if (await set({ mode: form.from, arrival: formAt, preheatMinutes: Math.round(form.preheat * 60) }, edit ? tr("Arrivée modifiée {when} : préchauffage {h} h avant", { when: when(formAt), h: form.preheat }) : tr("Arrivée prévue {when} : préchauffage {h} h avant", { when: when(formAt), h: form.preheat }))) arrivalOpen = false;
  }
  async function cancelArrival() {
    if (!mode?.arrival) return;
    if (await set({ mode: mode.mode, arrival: null, preheatMinutes: mode.preheatMinutes }, tr("Arrivée annulée : la maison reste en {v}", { v: MODE_LABELS[mode.mode] }))) arrivalOpen = false;
  }

  const OPTS = [
    { v: "home", label: tr("Présent"), icon: House },
    { v: "away", label: tr("Absent"), icon: DoorOpen },
    { v: "frost", label: tr("Hors-gel"), icon: Snowflake },
  ] as const;
</script>

{#if mode}
  <section class="panel hm" class:compact>
    <div class="row1">
      <b>{tr("Maison")}</b>
      <div class="opts" role="group" aria-label={tr("Mode de la maison")}>
        {#each OPTS as o (o.v)}
          <button class="opt" aria-pressed={mode.mode === o.v} disabled={busy} onclick={() => choose(o.v)}><o.icon size={16} /> {o.label}</button>
        {/each}
        <button class="opt arr" aria-pressed={mode.arrival !== null} disabled={busy} onclick={openArrival}><PlaneLanding size={16} /> {tr("Arrivée prévue")}</button>
      </div>
    </div>
    {#if mode.arrival}
      {@const heatAt = mode.arrival - mode.preheatMinutes * 60e3}
      <div class="arrival">
        <span class="a-ico"><PlaneLanding size={20} /></span>
        <div class="a-text">
          <b>{tr("Arrivée {arrival}", { arrival: when(mode.arrival, now) })}</b>
          <span>{tr("{v} jusqu'au préchauffage {heatAt}", { v: MODE_LABELS[mode.mode], heatAt: when(heatAt, now) })}{heatAt > now ? tr(" (dans {heatAt})", { heatAt: countdown(heatAt - now) }) : ""}</span>
        </div>
        <div class="a-count"><b>{countdown(mode.arrival - now)}</b><span>{tr("avant l'arrivée")}</span></div>
        <div class="a-act">
          <button class="btn small" disabled={busy} onclick={openArrival}>{tr("Modifier")}</button>
          <button class="btn small danger" disabled={busy} onclick={cancelArrival}>{tr("Annuler l'arrivée")}</button>
        </div>
      </div>
    {:else if mode.arrivingAt && mode.arrivingAt > now}
      <div class="arrival heat">
        <span class="a-ico"><Flame size={20} /></span>
        <div class="a-text">
          <b>{tr("Préchauffage en cours")}</b>
          <span>{tr("Arrivée {arrivingAt}", { arrivingAt: when(mode.arrivingAt, now) })}</span>
        </div>
        <div class="a-count"><b>{countdown(mode.arrivingAt - now)}</b><span>{tr("avant l'arrivée")}</span></div>
      </div>
    {:else}
      <p class="state">
        {#if mode.mode === "home"}
          {tr("Chaque pièce suit son planning ; les pièces sans planning gardent leur réglage.")}
        {:else if mode.mode === "away"}
          {tr("Toutes les pièces chauffées sont en")} <b>{tr("Éco")}</b>.
        {:else}
          {tr("Toute la maison est en")} <b>{tr("hors-gel")}</b>.
        {/if}
      </p>
    {/if}
  </section>

  <Sheet bind:open={arrivalOpen} title={tr("Arrivée prévue")}>
    <form class="form" onsubmit={(e) => (e.preventDefault(), void saveArrival())}>
      {#if mode.arrival}
        <p class="current"><PlaneLanding size={18} /> <span>{tr("Déjà programmée :")} <b>{when(mode.arrival, now)}</b>{tr(", dans {arrival}", { arrival: countdown(mode.arrival - now) })}</span></p>
      {/if}
      <p class="help">{tr("La maison reste protégée, puis se réchauffe avant ton arrivée.")}</p>
      <label class="field"><span>{tr("Jour")}</span><input class="input" type="date" bind:value={form.date} required /></label>
      <label class="field"><span>{tr("Heure d'arrivée")}</span><input class="input" type="time" bind:value={form.time} required /></label>
      <label class="field"><span>{tr("Préchauffer combien d'heures avant ?")}</span><input class="input" type="number" min="0" max="24" step="0.5" bind:value={form.preheat} /></label>
      <div class="field">
        <span>{tr("En attendant")}</span>
        <div class="opts">
          <button type="button" class="opt" aria-pressed={form.from === "frost"} onclick={() => (form.from = "frost")}><Snowflake size={16} /> {tr("Hors-gel")}</button>
          <button type="button" class="opt" aria-pressed={form.from === "away"} onclick={() => (form.from = "away")}><DoorOpen size={16} /> {tr("Absent (Éco)")}</button>
        </div>
      </div>
      {#if Number.isFinite(formAt) && formAt > now}
        <p class="recap">{tr("Arrivée dans")} <b>{countdown(formAt - now)}</b> {tr("· chauffage relancé")} <b>{when(Math.max(now, formAt - form.preheat * 3600e3), now)}</b></p>
      {/if}
      <button class="btn primary" type="submit" disabled={busy}>{mode.arrival ? tr("Enregistrer la modification") : tr("Programmer l'arrivée")}</button>
      {#if mode.arrival}
        <button class="btn danger" type="button" disabled={busy} onclick={cancelArrival}>{tr("Annuler l'arrivée")}</button>
      {/if}
    </form>
  </Sheet>
{/if}

<style>
  .hm {
    padding: 14px 18px;
    margin-bottom: 18px;
    display: grid;
    gap: 8px;
  }
  .row1 {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .opts {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .opt {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink-2);
    font: inherit;
    font-weight: 700;
    font-size: 0.88rem;
    cursor: pointer;
  }
  .opt[aria-pressed="true"] {
    background: var(--ink);
    color: var(--panel-solid, var(--panel));
    border-color: var(--ink);
  }
  .opt.arr[aria-pressed="true"] {
    background: var(--glacier);
    border-color: var(--glacier);
    color: #fff;
  }
  .state {
    margin: 0;
    color: var(--ink-2);
    font-size: 0.9rem;
  }
  .compact .state {
    font-size: 0.85rem;
  }
  .arrival {
    display: flex;
    align-items: center;
    gap: 10px 14px;
    flex-wrap: wrap;
    padding: 12px 14px;
    border-radius: 14px;
    border: 1px solid color-mix(in srgb, var(--glacier) 50%, var(--line));
    background: color-mix(in srgb, var(--glacier) 13%, var(--panel));
  }
  .arrival.heat {
    border-color: color-mix(in srgb, var(--accent) 50%, var(--line));
    background: color-mix(in srgb, var(--accent) 12%, var(--panel));
  }
  .a-ico {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    background: var(--glacier);
    color: #fff;
    flex-shrink: 0;
  }
  .heat .a-ico {
    background: var(--accent);
  }
  .a-text {
    display: grid;
    gap: 2px;
    flex: 1 1 220px;
    min-width: 0;
  }
  .a-text b {
    font-size: 1.02rem;
  }
  .a-text span,
  .a-count span {
    color: var(--ink-2);
    font-size: 0.86rem;
  }
  .a-count {
    display: grid;
    justify-items: end;
    gap: 0;
    margin-left: auto;
  }
  .a-count b {
    font-family: var(--display);
    font-size: 1.5rem;
    line-height: 1.15;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .a-act {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .form {
    display: grid;
    gap: 14px;
  }
  .current,
  .recap {
    margin: 0;
    padding: 10px 12px;
    border-radius: 12px;
    background: color-mix(in srgb, var(--glacier) 13%, var(--panel));
    font-size: 0.92rem;
  }
  .current {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .recap {
    background: var(--bg-2);
    color: var(--ink-2);
  }
  .recap b {
    color: var(--ink);
  }
</style>
