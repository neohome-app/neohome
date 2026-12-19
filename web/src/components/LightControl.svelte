<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Hourglass, LayoutGrid, Lightbulb, Pipette, Power, Sun } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { get, post } from "../lib/api";
  import { COLORS, lightState, lightSummary, nameOfWhite, whitesFor, kelvinToCss, type LightCaps, type LightValue } from "../lib/light";
  import { toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";
  import LightDial from "./LightDial.svelte";
  import Segmented from "./Segmented.svelte";
  import Sheet from "./Sheet.svelte";
  import Toggle from "./Toggle.svelte";

  /**
   * Réglage d'une lumière : marche / arrêt, luminosité, blancs, couleurs.
   * `compact` (page d'une pièce) garde l'essentiel sur une carte ; la fiche de l'appareil montre tout :
   * pour une lumière à blancs réglables, un cadran chaud ↔ froid, les scènes et la minuterie quand
   * la lampe en a, et un grand bouton marche / arrêt.
   */
  // `card` : la fiche complète, resserrée pour tenir dans une vignette de pièce.
  let { device, compact = false, card = false, disabled = false }: { device: Device; compact?: boolean; card?: boolean; disabled?: boolean } = $props();

  const caps = $derived((device.controls.light ?? { brightness: false, color: false }) as LightCaps);
  const s = $derived(lightState(device.readings ?? {}));
  const whites = $derived(whitesFor(caps.kelvin));
  let busy = $state(false);
  // Pendant qu'on fait glisser le curseur, c'est sa valeur qui s'affiche, pas le dernier relevé ;
  // une fois lâché, la valeur envoyée reste affichée jusqu'à ce que la lampe la confirme (8 s au plus),
  // sinon le curseur revient un instant à l'ancien réglage avant de repartir.
  let dragging = $state<number | null>(null);
  let sentLevel = $state<number | null>(null);
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  const level = $derived(dragging ?? sentLevel ?? s.brightness ?? 100);
  $effect(() => {
    if (sentLevel !== null && s.brightness !== null && Math.abs(s.brightness - sentLevel) <= 2) sentLevel = null;
  });
  function setLevel(v: number) {
    const b = Math.min(100, Math.max(1, Math.round(v)));
    sentLevel = b;
    dragging = null;
    clearTimeout(sentTimer);
    sentTimer = setTimeout(() => (sentLevel = null), 8000);
    return send({ brightness: b });
  }
  let picker = $state<HTMLInputElement>();

  async function send(value: LightValue, done?: string) {
    busy = true;
    try {
      await post(`/api/devices/${device.id}/command`, { action: "light", value });
      if (done) toast(done, "ok");
    } catch (e) {
      toast((e as Error).message, "error");
      sentLevel = null;
    } finally {
      busy = false;
      dragging = null;
    }
  }
  const sameWhite = (k: number) => s.on === true && s.mode === "white" && s.kelvin !== null && Math.abs(s.kelvin - k) < 150;
  const sameColor = (hex: string) => s.on === true && s.mode === "color" && s.color?.toLowerCase() === hex;

  /* ---- Fiche complète : cadran, scènes, minuterie ---- */
  type Extras = { scenes: Array<{ id: string; label: string; hint: string }>; scene: string | null; timer: { remaining: number; max: number } | null; options: Array<{ key: string; label: string; help: string; value: boolean }> };
  type Tab = "white" | "color" | "scene";
  let extras = $state<Extras>({ scenes: [], scene: null, timer: null, options: [] });
  // Le cadran en fer à cheval : le blanc si la lampe le règle, sinon la luminosité.
  const rich = $derived(!compact && (Boolean(caps.kelvin) || caps.brightness));
  const tabs = $derived([{ value: "white" as Tab, label: caps.kelvin ? tr("Blanc") : tr("Luminosité") }, ...(caps.color ? [{ value: "color" as Tab, label: tr("Couleur") }] : []), ...(extras.scenes.length ? [{ value: "scene" as Tab, label: tr("Scène") }] : [])]);
  // Tant qu'on n'a pas choisi d'onglet, il suit ce que fait la lampe.
  let picked = $state<Tab | null>(null);
  const tab = $derived<Tab>(picked && tabs.some((t) => t.value === picked) ? picked : s.mode === "scene" && extras.scenes.length ? "scene" : s.mode === "color" && caps.color ? "color" : "white");
  const span = $derived(caps.kelvin ? caps.kelvin.max - caps.kelvin.min : 1);
  const warmth = $derived(caps.kelvin && s.kelvin !== null ? Math.min(1, Math.max(0, (s.kelvin - caps.kelvin.min) / span)) : null);
  let timerOpen = $state(false);
  let moreOpen = $state(false);
  let minutes = $state(45);

  async function loadExtras() {
    if (document.visibilityState !== "visible") return;
    try {
      extras = await get<Extras>(`/api/devices/${device.id}/light`);
    } catch {
      /* lumière sans réglages supplémentaires */
    }
  }
  onMount(() => {
    if (compact) return;
    void loadExtras();
    const t = setInterval(loadExtras, 15_000);
    return () => clearInterval(t);
  });
  async function extra(body: Record<string, unknown>, done?: string) {
    busy = true;
    try {
      extras = await post<Extras>(`/api/devices/${device.id}/light`, body);
      if (done) toast(done, "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy = false;
    }
  }
  const setWarmth = (t: number) => send({ kelvin: Math.round((caps.kelvin!.min + t * span) / 10) * 10 });
  const span_ = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${String(Math.round((sec % 3600) / 60)).padStart(2, "0")}` : sec >= 60 ? `${Math.round(sec / 60)} min` : tr("moins d'une minute"));
  const remaining = $derived(extras.timer?.remaining ?? 0);
  async function startTimer(min: number) {
    await extra({ timer: Math.round(min * 60) }, tr("Minuterie lancée : {v} dans {min}", { v: s.on ? "extinction" : tr("allumage"), min: span_(min * 60) }));
    timerOpen = false;
  }
</script>

{#if rich}
  <div class="light rich" class:card class:off={s.on === false}>
    <div class="status">
      <h2>{s.on === null ? tr("État inconnu") : s.on ? tr("Allumée") : tr("Éteinte")}</h2>
      <p class="muted">{lightSummary(device.readings ?? {}).replace(/^(Allumée|Éteinte)( · )?/, "") || " "}{remaining > 0 ? tr(" · {v} dans {remaining}", { v: s.on ? tr("s'éteint") : tr("s'allume"), remaining: span_(remaining) }) : ""}</p>
    </div>
    {#if tabs.length > 1}<div class="tabs"><Segmented label={tr("Réglage de la lumière")} value={tab} options={tabs} onchange={(v) => (picked = v)} /></div>{/if}

    {#if tab === "white" && !caps.kelvin}
      <LightDial value={(s.brightness ?? 100) / 100} ramp="bright" label={tr("Luminosité de {name}", { name: device.name })} {disabled} dim={s.on === false} onchange={(t) => setLevel(t * 100)}>
        {#snippet children(t)}
          <b class="big num">{Math.max(1, Math.round(t * 100))} %</b>
          <span class="cap">{tr("Luminosité")}</span>
        {/snippet}
      </LightDial>
    {:else if tab === "white"}
      <LightDial value={warmth} label={tr("Température de couleur de {name}", { name: device.name })} {disabled} dim={s.on === false || s.mode === "scene"} onchange={setWarmth}>
        {#snippet children(t)}
          <b class="big num">{Math.round(t * 100)} %</b>
          <span class="cap">{tr("Température de couleur")}</span>
          <span class="cap faint">{nameOfWhite(caps.kelvin!.min + t * span)} · {Math.round((caps.kelvin!.min + t * span) / 10) * 10} K</span>
        {/snippet}
      </LightDial>
    {:else if tab === "color"}
      <div class="swatches free" role="group" aria-label={tr("Couleurs")}>
        {#each COLORS as c (c.hex)}
          <button class="sw" class:active={sameColor(c.hex)} style:--c={c.hex} disabled={busy || disabled} title={c.label} aria-label={c.label} aria-pressed={sameColor(c.hex)} onclick={() => send({ color: c.hex })}><small>{c.label}</small></button>
        {/each}
        <button class="sw any" disabled={busy || disabled} title={tr("Choisir une autre couleur")} aria-label={tr("Choisir une autre couleur")} onclick={() => picker?.click()}><Pipette size={16} /><small>{tr("Autre")}</small></button>
        <input bind:this={picker} class="hidden" type="color" value={s.color ?? "#ff7a00"} tabindex="-1" aria-hidden="true" onchange={(e) => send({ color: e.currentTarget.value })} />
      </div>
    {:else}
      <div class="scenes" role="group" aria-label={tr("Scènes")}>
        {#each extras.scenes as sc (sc.id)}
          <button class="scene" class:active={s.on === true && extras.scene === sc.id} disabled={busy || disabled} aria-pressed={s.on === true && extras.scene === sc.id} onclick={() => extra({ scene: sc.id })}>
            <b>{sc.label}</b><span>{sc.hint}</span>
          </button>
        {/each}
      </div>
      {#if s.on === true && extras.scene === "custom"}<p class="help center">{tr("La lampe joue une scène réglée dans l'appli Smart Life.")}</p>{/if}
    {/if}

    {#if caps.brightness && tab !== "scene" && (caps.kelvin || tab !== "white")}
      <label class="bright">
        <Sun size={22} aria-hidden="true" />
        <input class="slider" type="range" min="1" max="100" step="1" value={level} {disabled} style:--fill="{level}%" style:--tint={s.css} aria-label={tr("Luminosité de {name}", { name: device.name })} oninput={(e) => (dragging = Number(e.currentTarget.value))} onchange={(e) => setLevel(Number(e.currentTarget.value))} />
        <b class="num pct">{Math.round(level)} %</b>
      </label>
    {/if}

    <div class="bar">
      {#if extras.timer}
        <button class="side" class:armed={remaining > 0} disabled={disabled} onclick={() => (timerOpen = true)}><Hourglass size={22} /><span>{remaining > 0 ? span_(remaining) : tr("Minuterie")}</span></button>
      {:else}<span></span>{/if}
      <button class="power" class:lit={s.on === true} style:--tint={s.css} disabled={busy || disabled} aria-pressed={s.on === true} aria-label="{s.on ? tr("Éteindre") : tr("Allumer")} {device.name}" onclick={() => send({ on: !s.on })}><Power size={32} /></button>
      {#if extras.options.length}
        <button class="side" disabled={disabled} onclick={() => (moreOpen = true)}><LayoutGrid size={22} /><span>{tr("Plus")}</span></button>
      {:else}<span></span>{/if}
    </div>
  </div>

  <Sheet bind:open={timerOpen} title={s.on ? tr("Éteindre dans…") : tr("Allumer dans…")}>
    <div class="sheet">
      {#if remaining > 0}
        <div class="running"><span>{s.on ? tr("La lampe s'éteindra dans") : tr("La lampe s'allumera dans")} <b>{span_(remaining)}</b>.</span><button class="btn small" disabled={busy} onclick={() => extra({ timer: 0 }, tr("Minuterie annulée"))}>{tr("Annuler")}</button></div>
      {/if}
      <div class="presets">
        {#each [5, 15, 30, 60, 120] as m (m)}<button class="btn" disabled={busy} onclick={() => startTimer(m)}>{m < 60 ? `${m} min` : `${m / 60} h`}</button>{/each}
      </div>
      <form class="custom" onsubmit={(e) => (e.preventDefault(), void startTimer(minutes))}>
        <label class="field"><span>{tr("Autre durée (minutes)")}</span><input class="input" type="number" min="1" max="1440" step="1" bind:value={minutes} required /></label>
        <button class="btn primary" type="submit" disabled={busy}>{tr("Lancer")}</button>
      </form>
      <p class="help">{tr("La minuterie tourne dans la lampe elle-même : elle marche même si NeoHome est arrêté.")}</p>
    </div>
  </Sheet>

  <Sheet bind:open={moreOpen} title={tr("Plus de réglages")}>
    <div class="sheet">
      {#each extras.options as o (o.key)}
        <div class="opt">
          <div class="grow"><b>{o.label}</b><p class="help">{o.help}</p></div>
          <Toggle label={o.label} checked={o.value} disabled={busy || disabled} onchange={(v) => extra({ option: o.key, value: v })} />
        </div>
      {/each}
    </div>
  </Sheet>
{:else}
<div class="light" class:compact class:off={s.on === false}>
  <div class="top">
    <span class="bulb" style:--tint={s.on ? s.css : "var(--line-2)"} class:lit={s.on === true}><Lightbulb size={compact ? 22 : 28} /></span>
    <div class="grow">
      {#if !compact}<h2>{s.on === null ? tr("État inconnu") : s.on ? tr("Allumée") : tr("Éteinte")}</h2>{/if}
      <p class="muted">{compact ? lightSummary(device.readings ?? {}) : lightSummary(device.readings ?? {}).replace(/^(Allumée|Éteinte)( · )?/, "") || " "}</p>
    </div>
    <Toggle label={tr("Allumer ou éteindre {name}", { name: device.name })} checked={s.on === true} disabled={busy || disabled} onchange={(v) => send({ on: v })} />
  </div>

  {#if caps.brightness}
    <label class="row">
      <span class="lbl">{tr("Luminosité")}</span>
      <input
        class="slider"
        type="range"
        min="1"
        max="100"
        step="1"
        value={level}
        disabled={disabled}
        style:--fill="{level}%"
        style:--tint={s.css}
        aria-label={tr("Luminosité de {name}", { name: device.name })}
        oninput={(e) => (dragging = Number(e.currentTarget.value))}
        onchange={(e) => setLevel(Number(e.currentTarget.value))}
      />
      <b class="num pct">{Math.round(level)} %</b>
    </label>
  {/if}

  {#if whites.length}
    <div class="row">
      <span class="lbl">{tr("Blanc")}</span>
      <div class="swatches" role="group" aria-label={tr("Blancs")}>
        {#each compact ? whites.filter((_, i) => i % 2 === 0) : whites as w (w.kelvin)}
          <button class="sw" class:active={sameWhite(w.kelvin)} style:--c={kelvinToCss(w.kelvin)} disabled={busy || disabled} title="{w.label} · {w.kelvin} K" aria-label={tr("Blanc {label}", { label: w.label })} aria-pressed={sameWhite(w.kelvin)} onclick={() => send({ kelvin: w.kelvin })}>
            {#if !compact}<small>{w.label}</small>{/if}
          </button>
        {/each}
      </div>
    </div>
  {/if}

  {#if caps.color}
    <div class="row">
      <span class="lbl">{tr("Couleur")}</span>
      <div class="swatches" role="group" aria-label={tr("Couleurs")}>
        {#each COLORS as c (c.hex)}
          <button class="sw" class:active={sameColor(c.hex)} style:--c={c.hex} disabled={busy || disabled} title={c.label} aria-label={c.label} aria-pressed={sameColor(c.hex)} onclick={() => send({ color: c.hex })}>
            {#if !compact}<small>{c.label}</small>{/if}
          </button>
        {/each}
        <button class="sw any" disabled={busy || disabled} title={tr("Choisir une autre couleur")} aria-label={tr("Choisir une autre couleur")} onclick={() => picker?.click()}>
          <Pipette size={16} />
          {#if !compact}<small>{tr("Autre")}</small>{/if}
        </button>
        <!-- Le sélecteur de couleur du système : l'ordre part quand on valide, pas à chaque mouvement. -->
        <input bind:this={picker} class="hidden" type="color" value={s.color ?? "#ff7a00"} tabindex="-1" aria-hidden="true" onchange={(e) => send({ color: e.currentTarget.value })} />
      </div>
    </div>
  {/if}
</div>
{/if}

<style>
  .rich {
    gap: 22px;
    align-items: stretch;
  }
  /* En vignette (page d'une pièce) : même réglage, cadran plus petit. */
  .rich.card {
    gap: 14px;
    /* La carte prend la hauteur de sa ligne : le bouton marche / arrêt se pose en bas, pas au milieu du vide. */
    height: 100%;
    justify-content: space-between;
  }
  .rich.card .status h2 {
    font-size: 1.15rem;
  }
  .rich.card :global(.dial) {
    width: min(100%, 236px);
  }
  .rich.card .big {
    font-size: 1.8rem;
  }
  .rich.card .cap.faint {
    display: none;
  }
  .rich.card .power {
    width: 64px;
    height: 64px;
  }
  .rich.card .side {
    min-width: 64px;
  }
  .status {
    text-align: center;
  }
  .status h2,
  .status p {
    margin: 0;
  }
  .tabs {
    display: flex;
    justify-content: center;
  }
  .big {
    font-family: var(--display);
    font-size: 2.3rem;
    line-height: 1.1;
  }
  .cap {
    display: block;
    font-size: 0.86rem;
    color: var(--ink-2);
  }
  .cap.faint {
    color: var(--ink-3);
    font-size: 0.8rem;
  }
  .bright {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 12px;
    color: var(--ink-2);
  }
  .scenes {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 10px;
  }
  .scene {
    display: grid;
    gap: 2px;
    text-align: left;
    padding: 14px 16px;
    min-height: 68px;
    border-radius: var(--r-m);
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    font: inherit;
    cursor: pointer;
  }
  .scene span {
    font-size: 0.84rem;
    color: var(--ink-2);
  }
  .scene.active {
    border-color: var(--ink);
    box-shadow: 0 0 0 1px var(--ink);
  }
  .scene:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .scene:focus-visible,
  .power:focus-visible,
  .side:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 3px;
  }
  .help.center {
    text-align: center;
    margin: 0;
  }
  .swatches.free {
    justify-content: center;
    padding-top: 6px;
  }
  .bar {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    justify-items: center;
    gap: 12px;
    padding-top: 4px;
  }
  .power {
    width: 78px;
    height: 78px;
    border-radius: 50%;
    border: 1px solid var(--line-2);
    background: var(--panel-2);
    color: var(--ink-2);
    display: grid;
    place-items: center;
    cursor: pointer;
    transition:
      background 0.25s,
      box-shadow 0.25s;
  }
  /* Éteinte : le bouton invite à rallumer, aux couleurs de l'appli. */
  .rich.off .power:not(:disabled) {
    border: 2px solid color-mix(in srgb, var(--accent) 65%, transparent);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .power.lit {
    color: #1b2430;
    background: var(--tint);
    border-color: transparent;
    box-shadow:
      0 0 0 5px color-mix(in srgb, var(--tint) 22%, transparent),
      0 8px 26px color-mix(in srgb, var(--tint) 45%, transparent);
  }
  .power:disabled,
  .side:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .side {
    display: grid;
    justify-items: center;
    gap: 4px;
    min-width: 76px;
    min-height: 56px;
    padding: 8px 10px;
    border: 0;
    border-radius: var(--r-m);
    background: transparent;
    color: var(--ink-2);
    font: inherit;
    font-size: 0.82rem;
    font-weight: 700;
    cursor: pointer;
  }
  .side:hover:not(:disabled) {
    background: var(--bg-2);
  }
  .side.armed {
    color: var(--amber);
  }
  .sheet {
    display: grid;
    gap: 16px;
  }
  .running {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    border-radius: var(--r-m);
    background: var(--amber-soft);
    color: var(--ink);
  }
  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .custom {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: end;
    gap: 10px;
  }
  .opt {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .opt p {
    margin: 2px 0 0;
  }

  .light {
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .light.compact {
    gap: 12px;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .top h2 {
    margin: 0;
  }
  .top p {
    margin: 0;
    min-height: 1.2em;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .bulb {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    flex: none;
    color: var(--ink-3);
    background: var(--panel-2);
    border: 1px solid var(--line);
    transition:
      background 0.25s,
      box-shadow 0.25s;
  }
  .compact .bulb {
    width: 42px;
    height: 42px;
  }
  .bulb.lit {
    color: #1b2430;
    background: var(--tint);
    border-color: transparent;
    box-shadow:
      0 0 0 4px color-mix(in srgb, var(--tint) 22%, transparent),
      0 6px 22px color-mix(in srgb, var(--tint) 45%, transparent);
  }
  .row {
    display: grid;
    grid-template-columns: 92px 1fr auto;
    align-items: center;
    gap: 12px;
  }
  .compact .row {
    grid-template-columns: 1fr auto;
  }
  .compact .lbl {
    display: none;
  }
  .lbl {
    color: var(--ink-2);
    font-size: 0.92rem;
  }
  .pct {
    min-width: 3.4em;
    text-align: right;
  }
  .slider {
    appearance: none;
    width: 100%;
    height: 30px;
    border-radius: 999px;
    background: linear-gradient(90deg, color-mix(in srgb, var(--tint) 85%, #fff) 0 var(--fill), var(--bg-2) var(--fill) 100%);
    border: 1px solid var(--line);
    cursor: pointer;
    margin: 0;
  }
  .off .slider {
    filter: saturate(0.6);
    opacity: 0.8;
  }
  .slider::-webkit-slider-thumb {
    appearance: none;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: #fff;
    border: 1px solid var(--line-2);
    box-shadow: var(--shadow-1);
  }
  .slider::-moz-range-thumb {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: #fff;
    border: 1px solid var(--line-2);
    box-shadow: var(--shadow-1);
  }
  .slider:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .swatches {
    grid-column: 2 / -1;
    display: flex;
    flex-wrap: wrap;
    gap: 10px 12px;
  }
  .compact .swatches {
    grid-column: 1 / -1;
    gap: 8px;
  }
  .sw {
    position: relative;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: 1px solid rgb(27 36 48 / 14%);
    background: var(--c);
    cursor: pointer;
    padding: 0;
    margin-bottom: 18px;
    transition: transform 0.12s;
  }
  .compact .sw {
    width: 32px;
    height: 32px;
    margin-bottom: 0;
  }
  .sw:hover:not(:disabled) {
    transform: scale(1.08);
  }
  .sw:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .sw.active {
    box-shadow:
      0 0 0 3px var(--panel),
      0 0 0 5px var(--ink);
  }
  .sw:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 3px;
  }
  .sw small {
    position: absolute;
    top: calc(100% + 4px);
    left: 50%;
    transform: translateX(-50%);
    font-size: 0.72rem;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .sw.any {
    display: grid;
    place-items: center;
    color: #fff;
    background: conic-gradient(#ff0000, #ffd000, #00c853, #00c8ff, #0050ff, #8a2be2, #ff2d95, #ff0000);
  }
  .hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }
  @media (max-width: 560px) {
    .row {
      grid-template-columns: 1fr auto;
    }
    .lbl {
      grid-column: 1 / -1;
    }
    .swatches {
      grid-column: 1 / -1;
    }
  }
</style>
