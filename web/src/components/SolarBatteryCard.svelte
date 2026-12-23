<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { BatteryCharging } from "@lucide/svelte";
  import { get } from "../lib/api";
  import { ago } from "../lib/format";
  import { app } from "../lib/state.svelte";

  type Pack = { sn: string; soc: number | null; tempC: number | null };
  type Battery = {
    deviceId: string;
    host: string;
    ok: boolean;
    lastOk: number | null;
    lastError: string | null;
    product?: string | null;
    soc?: number | null;
    solarW?: number | null;
    homeOutputW?: number | null;
    batteryW?: number | null;
    gridInputW?: number | null;
    packs?: Pack[];
    packTempMaxC?: number | null;
  };
  type Z = { enabled: boolean; batteries: Battery[]; totals: { soc: number | null; solarW: number | null; homeOutputW: number | null; batteryW: number | null } | null };

  let z = $state<Z | null>(null);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const load = () =>
    get<Z>("/api/zendure")
      .then((x) => (z = x))
      .catch(() => {});
  $effect(() => {
    void app.tick;
    if (!z) void load();
    else if (z.enabled && !timer) timer = setTimeout(() => ((timer = null), void load()), 10_000);
  });

  const w = (v: number | null | undefined) => (typeof v === "number" ? `${Math.round(v).toLocaleString(locale)} W` : "–");
</script>

<section class="panel pad bat">
  <div class="section-head"><h2><BatteryCharging size={20} /> {tr("Batteries solaires")}</h2></div>
  {#if !z}
    <p class="muted">{tr("Lecture…")}</p>
  {:else if !z.enabled}
    <p class="muted">{tr("Quand les panneaux et les batteries Zendure seront installés, tu verras ici leur charge, ce que produisent les panneaux et ce qu'elles envoient à la maison.")}</p>
  {:else}
    {#each z.batteries as b (b.deviceId)}
      {#if !b.ok}
        <p class="err">{tr("Batterie {host} injoignable", { host: b.host })}{b.lastOk ? tr(" depuis {lastOk}", { lastOk: ago(b.lastOk) }) : ""}{tr(". Vérifie qu'elle est allumée et que l'accès local est activé dans l'appli Zendure.")}</p>
      {/if}
      {#if b.soc !== undefined}
        <div class="stats">
          <div class="stat main">
            <span class="l">{tr("Charge")}</span>
            <span class="v num">{typeof b.soc === "number" ? `${b.soc} %` : "–"}</span>
            <div class="gauge" aria-hidden="true"><span style:width={`${b.soc ?? 0}%`}></span></div>
          </div>
          <div class="stat"><span class="l">{tr("Panneaux")}</span><span class="v num">{w(b.solarW)}</span></div>
          <div class="stat"><span class="l">{tr("Vers la maison")}</span><span class="v num">{w(b.homeOutputW)}</span></div>
          <div class="stat">
            <span class="l">{tr("Batterie")}</span>
            <span class="v num">{w(b.batteryW === null || b.batteryW === undefined ? null : Math.abs(b.batteryW))}</span>
            <span class="s">{(b.batteryW ?? 0) > 0 ? tr("en charge") : (b.batteryW ?? 0) < 0 ? tr("se décharge") : tr("au repos")}</span>
          </div>
        </div>
        <p class="faint small">{b.product ?? "Zendure"} · {tr("{n} module{v}", { n: b.packs?.length ?? 0, v: (b.packs?.length ?? 0) > 1 ? "s" : "" })}{typeof b.packTempMaxC === "number" ? tr(" · {v} °C au plus chaud", { v: b.packTempMaxC.toLocaleString(locale) }) : ""}{b.lastOk ? tr(" · relevé {lastOk}", { lastOk: ago(b.lastOk) }) : ""}</p>
      {/if}
    {/each}
  {/if}
</section>

<style>
  .pad {
    padding: 18px;
    margin-bottom: 16px;
  }
  .bat {
    display: grid;
    gap: 12px;
  }
  .bat :global(h2) {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .section-head {
    margin: 0;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 10px;
  }
  .stat {
    display: grid;
    gap: 4px;
    align-content: start;
    padding: 12px 14px;
    border-radius: var(--r-m);
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .l {
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .v {
    font-size: 1.5rem;
    font-weight: 800;
  }
  .s,
  .small {
    font-size: 0.86rem;
  }
  .s {
    color: var(--ink-2);
  }
  .gauge {
    height: 6px;
    border-radius: 999px;
    background: var(--bg-2);
    overflow: hidden;
  }
  .gauge span {
    display: block;
    height: 100%;
    background: var(--moss);
  }
  .err {
    color: var(--alert);
    font-weight: 700;
  }
</style>
