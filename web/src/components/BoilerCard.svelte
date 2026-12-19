<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ChevronRight, Plug, PlugZap } from "@lucide/svelte";
  import Burner from "./Burner.svelte";
  import Art3D from "./Art3D.svelte";
  import { kindArt } from "../lib/art";
  import { time } from "../lib/format";
  import type { BoilerSummary } from "../lib/types";

  /** La chaudière en un coup d'œil : courant, brûleur, et « est-ce qu'elle marche ? ». */
  let { b, now }: { b: BoilerSummary; now: number } = $props();
  const bad = $derived(b.health === "no-heat" || b.health === "ignition-failures" || !b.powered);
  const n = $derived(b.lastHour.starts?.length ?? b.lastHour.cycles);
  const w = (v: number | null) => (v === null ? "–" : `${Math.round(v)} W`);
</script>

<a class="card panel" class:bad href="#/energie" aria-label={tr("Chaudière : voir le détail")}>
  <div class="title">
    <Art3D src={b.burnerOn ? "/3d/chaudiere-on.webp" : kindArt("boiler")} state={!b.powered ? "offline" : b.burnerOn ? "heat" : "off"} size={44} />
    <b>{tr("Chaudière")}</b>
  </div>
  <div class="states">
    <div class="st" class:ok={b.powered} class:off={!b.powered}>
      <span class="k">{tr("Courant")}</span>
      <span class="v">{#if b.powered}<PlugZap size={18} /> {tr("Oui")}{:else}<Plug size={18} /> {tr("Non")}{/if}</span>
    </div>
    <div class="st burner" class:on={b.burnerOn}>
      <span class="k">{tr("Brûleur")}</span>
      <span class="v"><Burner on={b.burnerOn} size={18} /> {b.burnerOn ? tr("ACTIF") : tr("INACTIF")}</span>
    </div>
    <div class="st">
      <span class="k">{tr("Conso.")}</span>
      <span class="v num">{w(b.watts)}</span>
    </div>
  </div>

  <p class="verdict">{b.verdict}</p>

  <!-- La dernière heure : un trait par allumage. -->
  <div class="hour" aria-label={n > 1 ? tr("{n} allumages dans la dernière heure", { n }) : tr("{n} allumage dans la dernière heure", { n })}>
    {#each b.lastHour.starts ?? [] as s (s)}
      <i style:left="{Math.max(0, Math.min(100, ((s - (now - 3600e3)) / 3600e3) * 100))}%" title={tr("Allumage à {s}", { s: time(s) })}></i>
    {/each}
  </div>
  <div class="axis faint"><span>{tr("il y a 1 h")}</span><span><b>{n}</b> {n > 1 ? tr("allumages") : tr("allumage")}</span><span>{tr("maintenant")}</span></div>

  {#if b.consumption?.idleW !== null || b.consumption?.activeW !== null}
    <p class="cons faint">{tr("Au repos ≈ {idleW} · en chauffe ≈ {activeW}", { idleW: w(b.consumption.idleW), activeW: w(b.consumption.activeW) })}</p>
  {/if}
  <ChevronRight class="chev" size={20} />
</a>

<style>
  .card {
    position: relative;
    display: grid;
    gap: 12px;
    padding: 18px 44px 16px 18px;
    text-decoration: none;
    color: var(--ink);
    margin-bottom: 22px;
    container-type: inline-size;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 1.05rem;
  }
  /* Dans une colonne étroite (tableau sur grand écran), les trois états se resserrent. */
  @container (max-width: 380px) {
    .states {
      gap: 6px;
    }
    /* « INACTIF » sortait de sa case (La Grange, 19/12) : la flamme s'efface, le mot garde sa place. */
    .v :global(.burner) {
      display: none;
    }
    .st {
      padding: 8px;
    }
    .k {
      font-size: 0.66rem;
    }
    .v {
      font-size: 0.92rem !important;
    }
  }
  .card.bad {
    border-color: var(--alert);
    background: linear-gradient(0deg, var(--alert-soft), var(--panel));
  }
  .states {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }
  .st {
    display: grid;
    gap: 4px;
    min-width: 0;
    padding: 10px 12px;
    border-radius: var(--r-m);
    background: var(--bg-2);
  }
  .k {
    font-size: 0.78rem;
    color: var(--ink-3);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .v {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 1.15rem;
    font-weight: 800;
  }
  .v :global(.burner) {
    width: 26px !important;
    height: 26px !important;
  }
  .st.ok .v {
    color: var(--moss);
  }
  .st.off .v {
    color: var(--alert);
  }
  .st.burner.on {
    background: var(--ember-soft);
  }
  .st.burner.on .v {
    color: var(--ember);
  }
  .verdict {
    font-weight: 700;
    font-size: 1.02rem;
  }
  .hour {
    position: relative;
    height: 22px;
    border-radius: 8px;
    background: var(--bg-2);
  }
  .hour i {
    position: absolute;
    top: 3px;
    bottom: 3px;
    width: 4px;
    margin-left: -2px;
    border-radius: 3px;
    background: var(--ember);
  }
  .axis {
    display: flex;
    justify-content: space-between;
    font-size: 0.78rem;
    margin-top: -6px;
  }
  .axis b {
    color: var(--ink);
  }
  .cons {
    font-size: 0.85rem;
  }
  .card :global(.chev) {
    position: absolute;
    right: 14px;
    top: 50%;
    translate: 0 -50%;
    color: var(--ink-3);
  }
  @media (max-width: 480px) {
    .states {
      gap: 6px;
    }
    .v {
      font-size: 0.98rem;
      gap: 4px;
    }
    .v :global(.burner) {
      display: none;
    }
    .st {
      padding: 8px 9px;
    }
    .k {
      font-size: 0.7rem;
    }
  }
</style>
