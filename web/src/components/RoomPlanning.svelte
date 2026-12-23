<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { CalendarClock, Minus, Plus, Undo2 } from "@lucide/svelte";
  import Info from "./Info.svelte";
  import { del, get, post, put } from "../lib/api";
  import { COLORS, LABELS, PRESETS, when, type Overview, type Preset, type RoomView } from "../lib/heating";
  import { app, isGuest, toast } from "../lib/state.svelte";
  import Toggle from "./Toggle.svelte";

  let { room }: { room: string } = $props();
  let view = $state<RoomView | null>(null);
  let programs = $state<Overview["programs"]>([]);
  let comfort = $state(20);
  let busy = $state(false);

  async function load() {
    try {
      const o = await get<Overview>("/api/heating");
      programs = o.programs;
      comfort = o.temps.comfort;
      view = o.rooms.find((r) => r.room === room) ?? null;
    } catch {
      /* pas de planning disponible : on n'affiche rien */
    }
  }
  $effect(() => {
    void app.tick;
    void load();
  });

  async function act(fn: () => Promise<unknown>, ok: string) {
    busy = true;
    try {
      await fn();
      toast(ok, "ok");
      await load();
    } catch (e) {
      toast((e as Error).message, "error", 7000);
    } finally {
      busy = false;
    }
  }
  const assign = (programId: string) => act(() => put(`/api/heating/rooms/${room}`, { programId: programId || null }), programId ? tr("Planning appliqué") : tr("Pièce en réglage manuel"));
  /** Pièce sans programme : − / + change la consigne de la pièce (elle ne s'arrête pas toute seule). */
  const manualRoom = $derived(view !== null && !view.programId);
  const bump = (delta: number) => {
    const t = view?.target;
    if (!t) return;
    const base = t.frost ? 10 : t.setpoint;
    const v = Math.max(5, Math.min(28, base + delta));
    // En Absent / Hors-gel, une pièce « Manuel » garde la dérogation (la consigne de la pièce reviendra au retour).
    if (manualRoom && (t.source === "manual" || t.source === "override")) return act(() => put(`/api/heating/rooms/${room}`, { manualSetpoint: Math.max(10, v) }), tr("Consigne de la pièce : {v} °C", { v: v.toLocaleString(locale) }));
    return act(() => post(`/api/heating/rooms/${room}/override`, { setpoint: v, until: "next" }), tr("Réglage temporaire jusqu'au prochain créneau"));
  };
  const preset = (p: Preset) => act(() => post(`/api/heating/rooms/${room}/override`, { preset: p, until: "next" }), tr("{v} jusqu'au prochain créneau", { v: LABELS[p] }));
  const cancel = () => act(() => del(`/api/heating/rooms/${room}/override`), manualRoom ? tr("Retour à la consigne de la pièce") : tr("Retour au programme"));
  const forget = () => act(() => put(`/api/heating/rooms/${room}`, { manualSetpoint: null }), tr("Plus de consigne de pièce : les têtes gardent la leur"));
  const follow = (v: boolean) => act(() => put(`/api/heating/rooms/${room}`, { followHouseMode: v }), v ? tr("La pièce suit les modes de la maison") : tr("La pièce ne suit plus les modes de la maison"));
</script>

{#if view}
  {@const t = view.target}
  <section class="panel plan">
    <div class="top">
      <span class="ic"><CalendarClock size={20} /></span>
      <div class="grow">
        <b>{tr("Planning")}</b>
        {#if t}
          <div class="now">
            <span class="tag" style:--c={t.preset ? COLORS[t.preset] : "var(--ember)"}>{t.source === "override" ? tr("Réglage temporaire") : t.source === "mode" ? (t.preset === "eco" ? tr("Maison en Absent") : tr("Maison en Hors-gel")) : t.source === "arrival" ? tr("Arrivée") : t.source === "manual" ? tr("Manuel") : t.preset ? LABELS[t.preset] : ""}</span>
            {#if t.source === "manual"}
              <span>{tr("Consigne de la pièce :")} <b class="num">{t.setpoint.toLocaleString(locale)} °C</b> <span class="muted">{tr("(manuel)")}</span></span>
            {:else}
              <span class="num big">{t.frost ? tr("Hors-gel") : `${t.setpoint.toLocaleString(locale)} °C`}</span>
            {/if}
            {#if t.next}<span class="muted">{tr("puis {v} ({setpoint} °C) {at}", { v: LABELS[t.next.preset], setpoint: t.next.setpoint, at: when(t.next.at) })}</span>{/if}
          </div>
          {#if t.source !== "manual" && manualRoom && typeof view.manualSetpoint === "number"}
            <div class="muted">{tr("Consigne de la pièce :")} {view.manualSetpoint.toLocaleString(locale)} {tr("°C (manuel), reprise ensuite.")}</div>
          {/if}
        {:else}
          <div class="muted">{tr("Réglage manuel : chaque tête garde la consigne que tu lui donnes.")}</div>
          {#if !isGuest() && !view.programId}
            <div><button class="btn small" disabled={busy} onclick={() => act(() => put(`/api/heating/rooms/${room}`, { manualSetpoint: comfort }), tr("Consigne de la pièce : {v} °C", { v: comfort.toLocaleString(locale) }))}>{tr("Fixer une consigne pour la pièce (")}{comfort.toLocaleString(locale)} °C)</button></div>
          {/if}
        {/if}
        {#if view.followHouseMode === false}<div class="muted nofollow">{tr("Ne suit pas les modes de la maison")}</div>{/if}
        {#if view.lastError}<div class="err">{tr("⚠ Dernier envoi : {lastError}", { lastError: view.lastError })}</div>{/if}
      </div>
      <select class="input sel" value={view.programId ?? ""} disabled={busy} onchange={(e) => assign((e.currentTarget as HTMLSelectElement).value)} aria-label={tr("Programme de la pièce")}>
        <option value="">{tr("Manuel")}</option>
        {#each programs as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
      </select>
    </div>
    {#if t}
      <div class="ctl">
        <button class="btn small" disabled={busy} onclick={() => bump(-0.5)} aria-label={tr("Baisser de 0,5 °C")}><Minus /></button>
        <button class="btn small" disabled={busy} onclick={() => bump(0.5)} aria-label={tr("Monter de 0,5 °C")}><Plus /></button>
        {#each PRESETS as p (p)}
          <button class="chip" style:--c={COLORS[p]} disabled={busy} onclick={() => preset(p)}>{LABELS[p]}</button>
        {/each}
        {#if view.override}<button class="btn ghost small" disabled={busy} onclick={cancel}><Undo2 /> {manualRoom ? (typeof view.manualSetpoint === "number" ? tr("Revenir à la consigne de la pièce") : tr("Annuler le réglage temporaire")) : tr("Reprendre le programme")}</button>{/if}
        {#if manualRoom && typeof view.manualSetpoint === "number" && !view.override}<button class="btn ghost small" disabled={busy} onclick={forget}>{tr("Ne plus fixer de consigne")}</button>{/if}
      </div>
      <p class="help planlink">
        <a href="#/planning">{manualRoom ? tr("Programmes") : tr("Modifier les programmes")}</a>
        <Info text={manualRoom ? tr("Pièce sans programme : − / + change la consigne de la pièce, qui reste en place. Confort, Éco… durent 3 h.") : tr("Un changement ici dure jusqu'au prochain créneau du programme.")} />
      </p>
    {/if}
    {#if !isGuest() && view.followHouseMode !== undefined}
      <div class="opt">
        <div class="grow">
          <span>{tr("Suit les modes de la maison")}</span>
          <small class="faint">
            {view.followHouseMode
              ? tr("Absent baisse la pièce en Éco (jamais plus haut que ce qu'elle a), Hors-gel la met en hors-gel, et les scènes « toute la maison » la règlent.")
              : tr("Absent, Hors-gel, l'arrivée prévue et les scènes « toute la maison » ne la touchent pas : elle ne suit que son programme. Pratique pour une chambre laissée en hors-gel.")}
          </small>
        </div>
        <Toggle label={tr("Suit les modes de la maison")} checked={view.followHouseMode} disabled={busy} onchange={follow} />
      </div>
    {/if}
  </section>
{/if}

<style>
  .plan {
    padding: 16px 18px;
    display: grid;
    gap: 12px;
    margin-bottom: 18px;
  }
  .top {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    flex-wrap: wrap;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    border-radius: 12px;
    background: var(--bg-2);
    color: var(--ink-2);
  }
  .grow {
    flex: 1;
    min-width: 200px;
    display: grid;
    gap: 4px;
  }
  .now {
    display: flex;
    gap: 10px;
    align-items: baseline;
    flex-wrap: wrap;
  }
  .tag {
    padding: 2px 10px;
    border-radius: 999px;
    font-size: 0.8rem;
    font-weight: 800;
    background: color-mix(in srgb, var(--c) 22%, var(--panel));
    color: var(--ink);
  }
  .big {
    font-size: 1.5rem;
    font-weight: 700;
  }
  .sel {
    width: auto;
    min-width: 170px;
  }
  .err {
    color: var(--alert);
    font-size: 0.85rem;
  }
  .nofollow {
    font-size: 0.85rem;
  }
  .opt {
    display: flex;
    gap: 12px;
    align-items: center;
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .opt small {
    display: block;
    font-size: 0.82rem;
  }
  .ctl {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    align-items: center;
  }
  .chip {
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid color-mix(in srgb, var(--c) 50%, var(--line));
    background: var(--panel);
    color: var(--ink);
    font: inherit;
    font-size: 0.85rem;
    font-weight: 700;
    cursor: pointer;
  }
  .chip:hover:not(:disabled) {
    background: color-mix(in srgb, var(--c) 16%, var(--panel));
  }
  @media (max-width: 640px) {
    .sel {
      width: 100%;
    }
  }
</style>
