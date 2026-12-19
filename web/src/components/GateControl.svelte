<script lang="ts">
  import { tr } from "../lib/i18n";
  import { BatteryMedium, BatteryWarning, CircleDot, Power } from "@lucide/svelte";
  import { ago } from "../lib/format";
  import { post } from "../lib/api";
  import { toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  /**
   * Porte de garage ou portail à impulsion : un simple bouton marche / arrêt. Un appui envoie
   * l'impulsion (la porte s'ouvre si elle est fermée, se ferme si elle est ouverte, s'arrête en route).
   * Pas de dessin de porte tant que NeoHome ne lit pas sa position réelle.
   * `remotes` : les boutons sans fil qui commandent aussi la porte (affichés avec leur pile).
   */
  let { device, disabled = false, compact = false, remotes = [] }: { device: Device; disabled?: boolean; compact?: boolean; remotes?: Device[] } = $props();
  const battery = (d: Device) => (typeof d.readings?.battery === "number" ? Math.round(d.readings.battery as number) : null);

  let busy = $state(false);
  let sent = $state(false);

  async function press() {
    if (busy || disabled) return;
    busy = true;
    try {
      await post(`/api/devices/${device.id}/command`, { action: "pulse", value: true, confirm: true });
      sent = true;
      setTimeout(() => (sent = false), 2500);
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      busy = false;
    }
  }
</script>

<div class="gate" class:compact>
  <button class="power" class:sent disabled={disabled || busy} onclick={press} aria-label={tr("{name} : actionner", { name: device.name })}>
    <Power size={compact ? 34 : 44} strokeWidth={2.2} />
  </button>
  <p class="hint">{sent ? tr("Impulsion envoyée") : tr("Un appui ouvre ou ferme, un autre l'arrête en route")}</p>

  {#each remotes as r (r.id)}
    {@const b = battery(r)}
    {@const B = b !== null && b < 20 ? BatteryWarning : BatteryMedium}
    <a class="remote" href="#/appareils/{r.id}">
      <CircleDot size={16} />
      <span class="grow">{r.name}{#if r.lastSeen}<span class="muted"> · {ago(r.lastSeen)}</span>{/if}</span>
      {#if b !== null}<span class="batt" class:low={b < 20}><B size={15} /> {b} %</span>{/if}
    </a>
  {/each}
</div>

<style>
  .gate {
    display: grid;
    gap: 12px;
    justify-items: center;
  }
  .power {
    width: 112px;
    height: 112px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    border: 1px solid var(--line-2);
    background: radial-gradient(circle at 35% 30%, var(--panel), var(--panel-2));
    color: var(--ink);
    box-shadow:
      inset 0 1px 0 rgb(255 255 255 / 30%),
      var(--shadow-2);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    transition:
      transform 0.12s ease,
      background 0.25s ease,
      color 0.25s ease;
  }
  .compact .power {
    width: 88px;
    height: 88px;
  }
  .power:active:not(:disabled) {
    transform: scale(0.96);
  }
  .power.sent {
    background: radial-gradient(circle at 35% 30%, #ffcf86, #ff9d3c);
    color: #3a2206;
    border-color: rgb(255 200 120 / 70%);
  }
  .power:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .hint {
    margin: 0;
    text-align: center;
    color: var(--ink-2);
    font-size: 0.9rem;
  }
  .remote {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 12px;
    background: var(--panel-2);
    color: var(--ink);
    text-decoration: none;
    font-size: 0.9rem;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .batt {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--ink-2);
  }
  .batt.low {
    color: var(--alert);
  }
</style>
