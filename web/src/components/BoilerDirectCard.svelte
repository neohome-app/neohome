<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ChevronRight, Droplets, Thermometer } from "@lucide/svelte";
  import Burner from "./Burner.svelte";
  import Art3D from "./Art3D.svelte";
  import { kindArt } from "../lib/art";
  import { ago } from "../lib/format";
  import type { Device } from "../lib/types";

  /**
   * La chaudière lue directement par son port de service (Viessmann Optolink), sur l'accueil : ce qu'elle fait,
   * l'eau chaude et la chaudière. Le détail et les réglages restent sur sa page d'appareil.
   */
  let { device }: { device: Device } = $props();

  const r = $derived((device.readings ?? {}) as Record<string, unknown>);
  const at = $derived((device.readingsAt ?? {}) as Record<string, number>);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const offline = $derived(/dead/i.test(String(r.nodeStatus ?? device.status ?? "")));
  const burning = $derived(r.burnerOn === true && !offline);
  const activity = $derived(offline ? "offline" : String(r.activity ?? "idle"));
  const SAY: Record<string, string> = {
    heating: tr("Chauffe la maison"),
    hotWater: tr("Chauffe l'eau chaude"),
    circulating: tr("Fait circuler l'eau"),
    idle: tr("En veille"),
    offline: tr("Ne répond plus"),
  };
  const say = $derived(SAY[activity] ?? SAY.idle!);
  const water = $derived(n(r.hotWaterTemp));
  const boiler = $derived(n(r.boilerTemp));
  const last = $derived(Math.max(0, ...Object.values(at).filter((t) => typeof t === "number")));
  const deg = (v: number | null) => (v === null ? "–" : `${Math.round(v)} °C`);
</script>

<a class="card panel" class:bad={offline} href="#/appareils/{device.id}" aria-label={tr("Chaudière : voir le détail")}>
  <div class="title">
    <Art3D src={burning ? "/3d/chaudiere-on.webp" : kindArt("boiler")} state={offline ? "offline" : burning ? "heat" : "off"} size={44} />
    <b>{tr("Chaudière")}</b>
  </div>
  <div class="states">
    <div class="st burner" class:on={burning}>
      <span class="k">{tr("Brûleur")}</span>
      <span class="v"><Burner on={burning} size={18} /> {burning ? tr("ACTIF") : tr("INACTIF")}</span>
    </div>
    <div class="st">
      <span class="k">{tr("Eau chaude")}</span>
      <span class="v num"><Droplets size={16} /> {deg(water)}</span>
    </div>
    <div class="st">
      <span class="k">{tr("Chaudière")}</span>
      <span class="v num"><Thermometer size={16} /> {deg(boiler)}</span>
    </div>
  </div>
  <p class="verdict">{say}</p>
  {#if last > 0}<p class="faint small">{tr("Lue directement par son port de service · {when}", { when: ago(last) })}</p>{/if}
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
  .card.bad {
    border-color: var(--alert);
    background: linear-gradient(0deg, var(--alert-soft), var(--panel));
  }
  .title {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 1.05rem;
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
    min-width: 0;
    font-size: 1.1rem;
    font-weight: 800;
    white-space: nowrap;
  }
  .st.burner.on {
    background: var(--ember-soft);
  }
  .st.burner.on .v {
    color: var(--ember);
  }
  .verdict {
    margin: 0;
    font-weight: 700;
    font-size: 1.02rem;
  }
  .small {
    margin: 0;
    font-size: 0.8rem;
  }
  .card :global(.chev) {
    position: absolute;
    right: 14px;
    top: 50%;
    translate: 0 -50%;
    color: var(--ink-3);
  }
  /* Colonne étroite : la flamme s'efface pour laisser la place au mot. */
  @container (max-width: 380px) {
    .states {
      gap: 6px;
    }
    .st {
      padding: 8px;
    }
    .k {
      font-size: 0.66rem;
    }
    .v {
      font-size: 0.92rem;
    }
    .v :global(.burner) {
      display: none;
    }
  }
</style>
