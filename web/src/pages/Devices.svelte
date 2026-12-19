<script lang="ts">
  import Art3D from "../components/Art3D.svelte";
  import ShutterIcon from "../components/ShutterIcon.svelte";
  import { deviceArt } from "../lib/art";
  import { tr } from "../lib/i18n";
  import { BatteryWarning, Calculator, Camera, ChevronRight, Plus, Search } from "@lucide/svelte";
  import CameraSheet from "../components/CameraSheet.svelte";
  import VirtualSheet from "../components/VirtualSheet.svelte";
  import { lowBatteries } from "../lib/battery";
  import { ago, deg } from "../lib/format";
  import { lightSummary } from "../lib/light";
  import { kindIcon } from "../lib/icons";
  import { app, isAdmin } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  let q = $state("");
  const rooms = $derived(new Map((app.home?.rooms ?? []).map((r) => [r.id, r.name])));
  const filtered = $derived(
    app.devices.filter((d) => !q || `${d.name} ${d.model ?? ""} ${rooms.get(d.room) ?? ""}`.toLowerCase().includes(q.toLowerCase())),
  );
  const groups = $derived.by(() => {
    const m = new Map<string, Device[]>();
    for (const d of filtered) m.set(d.room, [...(m.get(d.room) ?? []), d]);
    return [...m.entries()].sort((a, b) => (app.home?.rooms.findIndex((r) => r.id === a[0]) ?? 0) - (app.home?.rooms.findIndex((r) => r.id === b[0]) ?? 0));
  });

  function summary(d: Device) {
    const r = d.readings;
    if (d.kind === "trv" || d.kind === "thermostat") return [typeof r.temperature === "number" ? deg(r.temperature) : null, typeof r.setpoint === "number" ? tr("consigne {setpoint}", { setpoint: deg(r.setpoint) }) : null].filter(Boolean).join(" · ");
    if (d.kind === "boiler-plug" || d.kind === "plug") return [r.on === true ? tr("allumée") : r.on === false ? tr("coupée") : null, typeof r.powerW === "number" ? `${Math.round(r.powerW)} W` : null].filter(Boolean).join(" · ");
    if (d.kind === "light" && typeof r.on === "boolean") return lightSummary(r).toLowerCase();
    if (d.kind === "meter") return [typeof r.apparentPowerVA === "number" ? `${Math.round(r.apparentPowerVA)} VA` : null, typeof r.tariffPeriod === "string" ? r.tariffPeriod.toLowerCase() : null].filter(Boolean).join(" · ");
    if (d.kind === "boiler") {
      const doing = { heating: tr("chauffe la maison"), hotWater: tr("chauffe l'eau"), circulating: tr("fait circuler l'eau"), idle: tr("en veille") }[String(r.activity)];
      return [doing, typeof r.burnerPower === "number" && r.burnerPower > 0 ? `${Math.round(r.burnerPower)} %` : null, typeof r.hotWaterTemp === "number" ? tr("eau à {hotWaterTemp}", { hotWaterTemp: deg(r.hotWaterTemp) }) : null].filter(Boolean).join(" · ");
    }
    const prim = d.entities.filter((e) => e.enabled && e.category === "primary").slice(0, 2);
    return prim.map((e) => `${e.label} ${typeof e.value === "number" ? e.value : "–"}${e.unit ?? ""}`).join(" · ") || d.model || "";
  }
  let virtualOpen = $state(false);
  let cameraOpen = $state(false);
  const status = (d: Device) => (/dead/i.test(d.status ?? "") ? ["bad", tr("Ne répond pas")] : d.status ? ["ok", tr("En ligne")] : ["", "—"]);
</script>

<header class="head">
  <h1>{tr("Appareils")}</h1>
  <span class="hb">
    {#if isAdmin()}<button class="btn" onclick={() => (cameraOpen = true)}><Camera /> {tr("Caméra")}</button>{/if}
    <button class="btn" onclick={() => (virtualOpen = true)}><Calculator /> {tr("Virtuel")}</button>
    {#if isAdmin()}<a class="btn primary" href="#/ajouter"><Plus /> {tr("Ajouter")}</a>{/if}
  </span>
</header>
<VirtualSheet bind:open={virtualOpen} />
<CameraSheet bind:open={cameraOpen} />
<label class="search"><Search size={18} /><input class="input" placeholder={tr("Chercher un appareil, une pièce, un modèle")} bind:value={q} aria-label={tr("Chercher")} /></label>

{#each groups as [room, ds] (room)}
  <section>
    <h2 class="section-head">{rooms.get(room) ?? room}</h2>
    <div class="list">
      {#each ds as d (d.id)}
        {@const A = deviceArt(d)}
        {@const [cls, label] = status(d)}
        {@const low = lowBatteries(d)}
        <a class="row" href="#/appareils/{d.id}">
          {#if d.kind === "cover"}<ShutterIcon device={d} size={40} />{:else}<Art3D src={A.src} state={A.state} size={40} />{/if}
          <div class="grow">
            <div class="title">{d.name}</div>
            <div class="sub">{summary(d)}{d.lastSeen ? ` · ${ago(d.lastSeen)}` : ""}</div>
          </div>
          {#each low as b (b.label)}<span class="batt-alert" title={b.label}><BatteryWarning size={14} /> {b.short} {b.value} %</span>{/each}
          <span class="pill {cls}">{label}</span>
          <ChevronRight size={18} class="chev" />
        </a>
      {/each}
    </div>
  </section>
{:else}
  <p class="muted">{tr("Aucun appareil")}{q ? tr(" ne correspond") : ""}.</p>
{/each}

<style>
  .hb {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
  }
  .search {
    position: relative;
    display: block;
    margin-bottom: 20px;
    max-width: 520px;
  }
  .search :global(svg) {
    position: absolute;
    left: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--ink-3);
  }
  .search input {
    padding-left: 40px;
  }
  section {
    margin-bottom: 22px;
  }
  .row {
    text-decoration: none;
  }
  @media (max-width: 640px) {
    .row .pill.ok {
      display: none;
    }
  }
</style>
