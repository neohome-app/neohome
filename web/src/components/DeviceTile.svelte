<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import type { Snippet } from "svelte";
  import { ChevronDown, ChevronUp, Power, Square } from "@lucide/svelte";
  import Art3D from "./Art3D.svelte";
  import ShutterIcon from "./ShutterIcon.svelte";
  import Toggle from "./Toggle.svelte";
  import { post } from "../lib/api";
  import { deviceArt } from "../lib/art";
  import { deg } from "../lib/format";
  import { loadHome, toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  /**
   * Un appareil en tuile compacte : son objet 3D (teinté par son état), son nom, son état en clair,
   * et le geste le plus courant à portée de doigt (allumer, ouvrir, actionner). Toucher la tuile
   * ouvre le réglage complet (`onopen`). `arranging` : on range la page, la tuile ne commande rien.
   */
  let { device: d, arranging = false, onopen, extra }: { device: Device; arranging?: boolean; onopen?: () => void; extra?: Snippet } = $props();

  const r = $derived(d.readings ?? {});
  const dead = $derived(/dead/i.test(d.status ?? ""));
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

  /** Ce qu'on vient de demander, le temps que l'appareil le confirme. */
  let want = $state<boolean | null>(null);
  let busy = $state(false);
  const on = $derived(want ?? (r.on === true));
  const art = $derived(deviceArt({ ...d, readings: { ...r, on } }));

  const canPower = $derived(Boolean(d.controls?.power || d.controls?.light) && !d.critical && !dead && ["light", "plug", "switch"].includes(d.kind));
  const canCover = $derived(d.kind === "cover" && Boolean(d.controls?.cover) && !dead);
  const canPulse = $derived(d.kind === "gate" && Boolean(d.controls?.pulse) && !dead);

  const watts = $derived(num(r.powerW));
  const bright = $derived(num(r.brightness));
  const pos = $derived(num(r.position));
  const temp = $derived(num(r.temperature));
  const hum = $derived(num(r.humidity));
  const present = $derived(r.motion === 8 || r.motion === true || r.occupancy === true);

  const fmtW = (w: number) => (w >= 1000 ? `${(w / 1000).toLocaleString(locale, { maximumFractionDigits: 2 })} kW` : `${Math.round(w).toLocaleString(locale)} W`);

  /** L'état en une ligne courte. */
  const status = $derived.by(() => {
    if (dead) return tr("ne répond pas");
    switch (d.kind) {
      case "light":
        return on ? (bright !== null && bright > 0 && bright <= 100 ? tr("Allumée · {b} %", { b: Math.round(bright) }) : tr("Allumée")) : tr("Éteinte");
      case "plug":
      case "switch":
      case "boiler-plug":
        return on ? (watts !== null && watts >= 1 ? tr("Allumée · {w}", { w: fmtW(watts) }) : tr("Allumée")) : tr("Coupée");
      case "cover":
        return pos === null ? tr("Volet") : pos <= 0 ? tr("Fermé") : pos >= 100 ? tr("Ouvert") : tr("Ouvert à {p} %", { p: Math.round(pos) });
      case "gate":
        return tr("Un appui ouvre ou ferme");
      case "contact":
        return r.contact === true ? tr("Ouvert") : r.contact === false ? tr("Fermé") : tr("État inconnu");
      case "leak":
        return r.leak === true ? tr("Fuite détectée") : tr("Au sec");
      case "smoke":
        return r.smoke === true ? tr("Fumée détectée") : tr("Rien à signaler");
      case "motion":
        return present ? tr("Quelqu'un") : tr("Personne");
      case "boiler":
        return r.burnerOn === true ? tr("Brûleur allumé") : tr("En veille");
      case "camera":
        return r.camPrivate === true ? tr("Masquée") : tr("Filme");
      case "trv":
      case "thermostat": {
        const v = num(r.valvePosition);
        const b = num(r.battery);
        return [temp !== null ? deg(temp) : null, v !== null ? tr("vanne {v} %", { v: Math.round(v) }) : null, b !== null ? tr("pile {b} %", { b: Math.round(b) }) : null].filter(Boolean).join(" · ");
      }
      default:
        return d.model ?? "";
    }
  });

  async function power(v: boolean) {
    if (busy || arranging) return;
    busy = true;
    want = v;
    try {
      await post(`/api/devices/${d.id}/command`, { action: "power", value: v, confirm: true });
      void loadHome();
      setTimeout(() => (want = null), 15000);
    } catch (e) {
      want = null;
      toast((e as Error).message, "error");
    } finally {
      busy = false;
    }
  }

  async function cover(value: { position: number } | { stop: true }) {
    if (busy || arranging) return;
    busy = true;
    try {
      await post(`/api/devices/${d.id}/command`, { action: "cover", value });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy = false;
    }
  }

  async function pulse() {
    if (busy || arranging) return;
    busy = true;
    try {
      await post(`/api/devices/${d.id}/command`, { action: "pulse", value: true, confirm: true });
      toast(tr("{name} actionnée", { name: d.name }), "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setTimeout(() => (busy = false), 1500);
    }
  }
</script>

<div class="dev {art.state}" class:arranging>
  {#if onopen && !arranging}<button class="open" type="button" onclick={onopen} aria-label={tr("Réglages de {name}", { name: d.name })}></button>{/if}
  <div class="top">
    {#if d.kind === "cover"}<ShutterIcon device={d} size={52} />{:else}<Art3D src={art.src} state={art.state} size={52} />{/if}
    <span class="txt">
      <b>{d.name}</b>
      <span class="st">{status}</span>
    </span>
    {#if canPower}
      <span class="ctl"><Toggle checked={on} label={on ? tr("Éteindre {name}", { name: d.name }) : tr("Allumer {name}", { name: d.name })} disabled={busy || arranging} onchange={(v) => void power(v)} /></span>
    {/if}
  </div>

  {#if extra}
    {@render extra()}
  {:else if d.kind === "light" && on && bright !== null && bright > 0}
    <div class="bar" aria-hidden="true"><span style:width="{Math.min(100, bright)}%"></span></div>
  {:else if canCover}
    <div class="row ctl">
      <button class="round" type="button" disabled={busy || arranging} onclick={() => void cover({ position: 100 })} aria-label={tr("Monter {name}", { name: d.name })}><ChevronUp size={18} /></button>
      {#if d.controls.cover?.stop !== false}<button class="round" type="button" disabled={busy || arranging} onclick={() => void cover({ stop: true })} aria-label={tr("Arrêter {name}", { name: d.name })}><Square size={14} /></button>{/if}
      <button class="round" type="button" disabled={busy || arranging} onclick={() => void cover({ position: 0 })} aria-label={tr("Descendre {name}", { name: d.name })}><ChevronDown size={18} /></button>
    </div>
  {:else if canPulse}
    <button class="press ctl" type="button" disabled={busy || arranging} onclick={() => void pulse()}><Power size={18} /> {busy ? tr("Envoyé") : tr("Actionner")}</button>
  {:else if (d.kind === "sensor" || d.kind === "motion") && (temp !== null || hum !== null)}
    <div class="nums">
      {#if temp !== null}<span><span class="n num">{deg(temp)}</span><small>{tr("température")}</small></span>{/if}
      {#if hum !== null}<span><span class="n num">{Math.round(hum)} %</span><small>{tr("humidité")}</small></span>{/if}
    </div>
  {/if}
</div>

<style>
  .dev {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    min-width: 0;
    border-radius: 22px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: var(--shadow-1);
    transition:
      background 0.25s ease,
      border-color 0.25s ease,
      box-shadow 0.25s ease;
  }
  .dev.on {
    background: linear-gradient(160deg, rgb(255 196 110 / 26%), rgb(255 150 60 / 6%)), var(--panel);
    border-color: rgb(255 190 110 / 55%);
    box-shadow: 0 0 26px rgb(255 170 80 / 16%);
  }
  .dev.heat {
    background: linear-gradient(160deg, rgb(255 120 60 / 22%), rgb(255 80 40 / 5%)), var(--panel);
    border-color: rgb(255 140 90 / 50%);
  }
  .dev.alert {
    background: linear-gradient(160deg, rgb(255 80 70 / 22%), rgb(255 50 40 / 5%)), var(--panel);
    border-color: rgb(255 110 100 / 60%);
  }
  .dev.offline {
    opacity: 0.75;
  }
  .dev.arranging {
    cursor: grab;
  }
  /* Toute la tuile ouvre le réglage complet ; les commandes passent par-dessus. */
  .open {
    position: absolute;
    inset: 0;
    border: 0;
    background: none;
    border-radius: inherit;
    cursor: pointer;
    z-index: 0;
  }
  .open:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 2px;
  }
  .txt b {
    font-size: 0.95rem;
    font-weight: 650;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .st {
    font-size: 0.82rem;
    color: var(--ink-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ctl {
    position: relative;
    z-index: 1;
  }
  .bar {
    position: relative;
    height: 6px;
    border-radius: 999px;
    background: var(--line);
    overflow: hidden;
  }
  .bar span {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: inherit;
    background: linear-gradient(90deg, #ffcf86, #ffb347);
  }
  .row {
    display: flex;
    gap: 8px;
  }
  .round {
    flex: 1;
    height: 36px;
    display: grid;
    place-items: center;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    cursor: pointer;
  }
  .round:hover:not(:disabled) {
    border-color: var(--line-2);
  }
  .press {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 40px;
    border-radius: 12px;
    border: 1px solid var(--line-2);
    background: var(--panel-2);
    color: var(--ink);
    font-weight: 700;
    cursor: pointer;
  }
  .press:active:not(:disabled) {
    transform: scale(0.98);
  }
  .nums {
    display: flex;
    justify-content: space-around;
    text-align: center;
  }
  .nums .n {
    display: block;
    font-size: 1.5rem;
    font-weight: 300;
    letter-spacing: -0.02em;
  }
  .nums small {
    color: var(--ink-3);
    font-size: 0.75rem;
  }
  button:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>
