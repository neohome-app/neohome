<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Minus, Plus, RefreshCw } from "@lucide/svelte";
  import { post, put } from "../lib/api";
  import { ago, deg, MODE_FR, ZW_MODE } from "../lib/format";
  import { app, toast } from "../lib/state.svelte";
  import type { Device, HeatMode } from "../lib/types";
  import ThermoDial from "./ThermoDial.svelte";

  /**
   * @param pilot radiateur piloté en tout ou rien par la sonde de la pièce : on montre la
   *              température voulue de la pièce (pas les 24 / 8 °C envoyés à la tête), et − / +
   *              change la température voulue de la pièce (dérogation jusqu'au prochain créneau).
   */
  let { device, pilot = null, onpilot, compact = false }: { device: Device; pilot?: { room: string; wanted: number; state: "open" | "closed"; manual?: boolean } | null; onpilot?: () => void; compact?: boolean } = $props();

  const r = $derived(device.readings);
  const ctl = $derived(device.controls);
  const dead = $derived(/dead/i.test(device.status ?? ""));
  const currentMode = $derived(typeof r.mode === "number" ? (ZW_MODE[r.mode] as HeatMode | undefined) : undefined);
  let wanted = $state<number | null>(null);
  let sending = $state(false);
  let refreshing = $state(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const raw = $derived(typeof r.setpoint === "number" ? r.setpoint : null);
  const shown = $derived(wanted ?? (pilot ? pilot.wanted : raw));

  const label = (m: HeatMode) => device.profile?.modeLabels?.[m] ?? MODE_FR[m];

  function step(delta: number) {
    if (!ctl.setpoint || shown === null) return;
    // Piloté : on règle la pièce par pas de 0,5 °C (comme le planning), de 5 à 28 °C.
    const { min, max, step: s } = pilot ? { min: 8, max: 28, step: 0.5 } : ctl.setpoint;
    wanted = Math.min(max, Math.max(min, Math.round((shown + delta * s) / s) * s));
    if (timer) clearTimeout(timer);
    timer = setTimeout(sendSetpoint, 1100);
  }

  async function sendSetpoint() {
    if (wanted === null) return;
    const v = wanted;
    sending = true;
    try {
      if (pilot) {
        // Pièce sans programme : la consigne de la pièce change pour de bon ; sinon dérogation.
        if (pilot.manual) {
          await put(`/api/heating/rooms/${pilot.room}`, { manualSetpoint: v });
          toast(tr("Consigne de la pièce : {v}", { v: deg(v) }), "ok");
        } else {
          await post(`/api/heating/rooms/${pilot.room}/override`, { setpoint: v, until: "next" });
          toast(tr("Pièce réglée à {v} jusqu'au prochain créneau", { v: deg(v) }), "ok");
        }
        onpilot?.();
        return;
      }
      await post(`/api/devices/${device.id}/command`, { action: "setpoint", value: v });
      toast(tr("{name} : consigne {v} envoyée", { name: device.name, v: deg(v) }), "ok");
      device.readings.setpoint = v;
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      sending = false;
      wanted = null;
    }
  }

  async function setMode(m: HeatMode) {
    sending = true;
    try {
      await post(`/api/devices/${device.id}/command`, { action: "mode", value: m });
      toast(`${device.name} : ${label(m)}`, "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      sending = false;
    }
  }

  async function refresh() {
    refreshing = true;
    try {
      const res = await post<{ refreshed: string[]; skipped?: string }>(`/api/devices/${device.id}/refresh`);
      toast(res.refreshed.length ? tr("Valeurs relues à l'instant") : (res.skipped ?? tr("Rien de nouveau")), res.refreshed.length ? "ok" : "info");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      refreshing = false;
    }
  }
</script>

{#if compact}
  <!-- Tuile de la pièce : la consigne et − / + ; le cadran et les modes sont dans le réglage complet. -->
  {#if ctl.setpoint && !dead}
    <div class="mini" aria-label={pilot ? tr("Température voulue dans la pièce") : tr("Consigne")}>
      <button class="round" onclick={() => step(-1)} disabled={sending || shown === null} aria-label={pilot ? tr("Baisser la température de la pièce") : tr("Baisser la consigne")}><Minus size={18} /></button>
      <span class="val"><output class="num">{deg(shown)}</output><small>{wanted !== null ? tr("envoi…") : pilot ? tr("pièce") : tr("consigne")}</small></span>
      <button class="round" onclick={() => step(1)} disabled={sending || shown === null} aria-label={pilot ? tr("Monter la température de la pièce") : tr("Monter la consigne")}><Plus size={18} /></button>
    </div>
  {/if}
{:else}
<div class="heat">
  <ThermoDial temperature={typeof r.temperature === "number" ? r.temperature : null} setpoint={shown} heating={typeof r.valvePosition === "number" && r.valvePosition > 5} dim={dead} />
  <div class="side">
    {#if pilot}
      <span class="pilot {pilot.state}">{tr("Piloté par la sonde :")} {pilot.state === "open" ? tr("ouvert") : tr("fermé")}</span>
    {/if}
    {#if ctl.setpoint && !dead}
      <div class="stepper" aria-label={pilot ? tr("Température voulue dans la pièce") : tr("Consigne")}>
        <button class="btn" onclick={() => step(-1)} disabled={sending || shown === null} aria-label={pilot ? tr("Baisser la température de la pièce") : tr("Baisser la consigne")}><Minus /></button>
        <output class="num">{deg(shown)}</output>
        <button class="btn" onclick={() => step(1)} disabled={sending || shown === null} aria-label={pilot ? tr("Monter la température de la pièce") : tr("Monter la consigne")}><Plus /></button>
      </div>
      {#if wanted !== null}<p class="faint small">{tr("Envoi dans un instant…")}</p>{/if}
      {#if pilot}
        {#if pilot.manual}<p class="small">{tr("Consigne de la pièce :")} <b>{pilot.wanted.toLocaleString(locale)} °C</b> <span class="faint">{tr("(manuel)")}</span></p>{/if}
        <p class="faint small">{tr("Réglé par la sonde : − / + change la pièce, pas la tête. Tête à {raw}.", { raw: deg(raw) })}</p>
      {/if}
    {/if}
    {#if ctl.modes?.length && !dead && !pilot}
      <div class="modes" role="group" aria-label={tr("Mode")}>
        {#each ctl.modes as m (m)}
          <button class="chip" aria-pressed={currentMode === m} disabled={sending} onclick={() => setMode(m)}>{label(m)}</button>
        {/each}
      </div>
    {/if}
    {#if dead}
      <p class="pill bad">{tr("Ne répond pas")}</p>
    {:else if !app.home?.control.enabled}
      <p class="help">{tr("Pilotage désactivé sur ce serveur.")}</p>
    {/if}
    <p class="help">
      {tr("Mesuré {temperature}", { temperature: ago(device.readingsAt.temperature) })}
      <button class="btn ghost small" onclick={refresh} disabled={refreshing} aria-label={tr("Relire maintenant")}><RefreshCw class={refreshing ? "spin" : ""} /> {tr("Relire")}</button>
    </p>
  </div>
</div>
{/if}

<style>
  .mini {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .mini .round {
    width: 40px;
    height: 40px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    cursor: pointer;
  }
  .mini .round:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .mini .val {
    display: grid;
    justify-items: center;
    line-height: 1.1;
  }
  .mini output {
    font-size: 1.7rem;
    font-weight: 300;
    letter-spacing: -0.02em;
  }
  .mini small {
    color: var(--ink-3);
    font-size: 0.75rem;
  }
  /* Cadran au-dessus des réglages ; côte à côte seulement s'il y a vraiment la place. */
  .heat {
    display: flex;
    flex-direction: column;
    gap: 16px;
    align-items: center;
  }
  .side {
    display: grid;
    gap: 12px;
    justify-items: center;
  }
  @container (min-width: 600px) {
    .heat {
      flex-direction: row;
      justify-content: center;
      gap: 32px;
    }
    .side {
      justify-items: start;
    }
  }
  .stepper {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .stepper .btn {
    width: 48px;
    height: 48px;
    border-radius: 50%;
    padding: 0;
  }
  output {
    font-size: 2rem;
    font-weight: 700;
    min-width: 92px;
    text-align: center;
  }
  .modes {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .chip {
    border: 1px solid var(--line-2);
    background: var(--panel);
    border-radius: 999px;
    padding: 6px 14px;
    font-weight: 700;
    cursor: pointer;
  }
  .chip[aria-pressed="true"] {
    background: var(--ember);
    border-color: var(--ember);
    color: #fff;
  }
  .small {
    font-size: 0.85rem;
    margin: 0;
    max-width: 30ch;
    text-align: center;
  }
  @container (min-width: 600px) {
    .small {
      text-align: start;
    }
  }
  .pilot {
    padding: 4px 12px;
    border-radius: 999px;
    font-size: 0.84rem;
    font-weight: 800;
  }
  .pilot.open {
    background: var(--ember-soft);
    color: var(--ember);
  }
  .pilot.closed {
    background: var(--glacier-soft);
    color: var(--glacier);
  }
  .help {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  :global(.spin) {
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
