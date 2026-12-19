<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ChevronDown, ChevronUp, Square } from "@lucide/svelte";
  import { post } from "../lib/api";
  import { coverState } from "../lib/cover";
  import ShutterIcon from "./ShutterIcon.svelte";
  import { toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  /**
   * Volet roulant : monter, arrêter, descendre, et un curseur pour l'ouvrir en partie.
   * Le dessin de la fenêtre suit la position réelle annoncée par le volet (y compris quand il
   * a été manœuvré au mur). `compact` : la même chose, resserrée pour la vignette d'une pièce.
   */
  let { device, compact = false, disabled = false }: { device: Device; compact?: boolean; disabled?: boolean } = $props();

  const s = $derived(coverState(device.readings ?? {}, device.readingsAt ?? {}));
  const canStop = $derived(device.controls.cover?.stop !== false);
  let busy = $state(false);
  // Pendant qu'on fait glisser le curseur, c'est sa valeur qui s'affiche, pas le dernier relevé.
  let dragging = $state<number | null>(null);
  const shown = $derived(dragging ?? s.position ?? 0);
  const off = $derived(disabled || busy);

  async function send(value: { position: number } | { stop: true }) {
    busy = true;
    try {
      await post(`/api/devices/${device.id}/command`, { action: "cover", value });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy = false;
      dragging = null;
    }
  }
</script>

<div class="cover" class:compact>
  <div class="top">
    <ShutterIcon {device} preview={dragging} size={compact ? 64 : 84} />
    <div class="what">
      <div class="big num">{s.position === null && dragging === null ? "–" : shown === 0 ? tr("Fermé") : shown === 100 ? tr("Ouvert") : `${shown} %`}</div>
      <!-- Le dessin montre déjà s'il monte ou descend ; le texte reste pour les lecteurs d'écran. -->
      {#if s.moving === "opening" || s.moving === "closing"}<div class="sr" aria-live="polite">{s.label}</div>{:else}<div class="muted">{s.label}</div>{/if}
    </div>
  </div>

  <div class="keys" role="group" aria-label={tr("Commandes de {name}", { name: device.name })}>
    <button class="key" disabled={off || (s.position === 100 && s.moving !== "closing")} onclick={() => send({ position: 100 })} aria-label={tr("Ouvrir {name}", { name: device.name })}><ChevronUp size={22} /><span>{tr("Ouvrir")}</span></button>
    <button class="key stop" disabled={off || !canStop} onclick={() => send({ stop: true })} aria-label={tr("Arrêter {name}", { name: device.name })}><Square size={18} /><span>{tr("Stop")}</span></button>
    <button class="key" disabled={off || (s.position === 0 && s.moving !== "opening")} onclick={() => send({ position: 0 })} aria-label={tr("Fermer {name}", { name: device.name })}><ChevronDown size={22} /><span>{tr("Fermer")}</span></button>
  </div>

  <label class="slide">
    <span class="muted">{tr("Ouverture")}</span>
    <input
      type="range"
      min="0"
      max="100"
      step="5"
      value={shown}
      disabled={off}
      aria-label={tr("Ouverture de {name}", { name: device.name })}
      aria-valuetext="{shown} %"
      oninput={(e) => (dragging = Number(e.currentTarget.value))}
      onchange={(e) => send({ position: Number(e.currentTarget.value) })}
    />
    <span class="num pct">{shown} %</span>
  </label>
</div>

<style>
  .cover {
    display: grid;
    gap: 14px;
    align-content: start;
  }
  .cover:not(.compact) {
    max-width: 440px;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .big {
    font-size: 1.7rem;
    font-weight: 700;
    line-height: 1.1;
  }
  .compact .big {
    font-size: 1.35rem;
  }
  .keys {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .key {
    display: grid;
    justify-items: center;
    gap: 2px;
    min-height: 56px;
    padding: 8px 4px;
    border-radius: 14px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    font: inherit;
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  .key:hover:not(:disabled) {
    background: var(--bg-2);
  }
  .key:active:not(:disabled) {
    transform: scale(0.97);
  }
  .key:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 2px;
  }
  .key:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .key.stop {
    color: var(--ink-2);
  }
  .slide {
    display: grid;
    grid-template-columns: auto 1fr 3.4em;
    align-items: center;
    gap: 10px;
    font-size: 0.9rem;
  }
  .slide input {
    width: 100%;
    accent-color: var(--ink);
    min-height: 28px;
  }
  .pct {
    text-align: right;
  }
</style>
