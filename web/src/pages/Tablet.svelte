<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { X } from "@lucide/svelte";
  import { onMount } from "svelte";
  import BoilerCard from "../components/BoilerCard.svelte";
  import HouseModeCard from "../components/HouseMode.svelte";
  import RoomTile from "../components/RoomTile.svelte";
  import { deg, thermal } from "../lib/format";
  import { app, isTabletAccount } from "../lib/state.svelte";
  import { wxIcon, wxLabel } from "../lib/weather";

  /** Mode tablette murale : plein écran, gros caractères, l'écran reste allumé. */
  const h = $derived(app.home);
  let now = $state(Date.now());
  const rooms = $derived(h ? [...h.rooms].filter((r) => r.temperature !== null).sort((a, b) => a.sort - b.sort) : []);

  onMount(() => {
    const t = setInterval(() => (now = Date.now()), 15_000);
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const keep = () => void nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    keep();
    document.addEventListener("visibilitychange", keep);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", keep);
      void lock?.release();
    };
  });
  const clock = $derived(new Date(now).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }));
  const date = $derived(new Date(now).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" }));
</script>

<div class="tablet">
  <header>
    <div>
      <div class="clock num">{clock}</div>
      <div class="date">{date}</div>
    </div>
    {#if h}
      <div class="temps">
        <div style:--c={thermal(h.indoor)}><span class="lbl">{tr("Dedans")}</span><span class="big num">{deg(h.indoor)}</span></div>
        <div style:--c={thermal(h.outside?.temperature ?? null)}>
          <span class="lbl">{tr("Dehors")} {#if h.outside}{@const W = wxIcon(h.outside.code, h.outside.isDay !== false)}<W size={22} />{/if}</span>
          <span class="big num">{deg(h.outside?.temperature ?? null)}</span>
          <span class="faint">{h.outside ? wxLabel(h.outside.code) : ""}</span>
        </div>
      </div>
    {/if}
    {#if !isTabletAccount()}<a class="exit" href="#/" aria-label={tr("Quitter le mode tablette")}><X size={22} /></a>{/if}
  </header>
  <HouseModeCard compact />
  {#if h?.boiler}<BoilerCard b={h.boiler} now={h.now} />{/if}
  <div class="grid">
    {#each rooms as r (r.id)}<RoomTile room={r} />{/each}
  </div>
</div>

<style>
  .tablet {
    min-height: 100dvh;
    padding: 24px clamp(16px, 3vw, 40px);
    background: var(--bg);
    color: var(--ink);
  }
  header {
    display: flex;
    align-items: flex-start;
    gap: 24px;
    margin-bottom: 20px;
    flex-wrap: wrap;
  }
  .clock {
    font: 700 clamp(3rem, 8vw, 6rem) / 1 var(--display);
    letter-spacing: -0.03em;
  }
  .date {
    color: var(--ink-2);
    font-size: 1.2rem;
    margin-top: 6px;
  }
  .date::first-letter {
    text-transform: uppercase;
  }
  .temps {
    display: flex;
    gap: 32px;
    margin-left: auto;
  }
  .temps > div {
    display: grid;
  }
  .lbl {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    color: var(--ink-2);
    font-weight: 700;
  }
  .big {
    font: 700 clamp(2.4rem, 5vw, 3.6rem) / 1.05 var(--display);
    color: var(--c);
  }
  .exit {
    color: var(--ink-3);
    padding: 6px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 14px;
    margin-top: 18px;
  }
</style>
