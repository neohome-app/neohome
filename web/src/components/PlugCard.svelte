<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Power } from "@lucide/svelte";
  import { get, post } from "../lib/api";
  import { ago } from "../lib/format";
  import { app, toast } from "../lib/state.svelte";
  import type { Device } from "../lib/types";

  /** Prise connectée, en carte comme un radiateur : cadran de puissance, marche / arrêt, coût sur l'année. */
  let { device }: { device: Device } = $props();

  const r = $derived((device.readings ?? {}) as Record<string, unknown>);
  const at = $derived((device.readingsAt ?? {}) as Record<string, number>);
  const watts = $derived(typeof r.powerW === "number" ? (r.powerW as number) : null);
  const on = $derived(typeof r.on === "boolean" ? (r.on as boolean) : null);
  const kwh = $derived(typeof r.energyKWh === "number" ? (r.energyKWh as number) : null);

  // Moyenne sur 24 h (pondérée par la durée de chaque valeur), pour le coût sur l'année
  let avg = $state<{ w: number; hours: number } | null>(null);
  $effect(() => {
    void app.tick;
    const id = device.id;
    get<{ points: Array<[number, number]> }>(`/api/devices/${id}/history?key=powerW&range=24h`)
      .then(({ points }) => {
        if (points.length < 2) return void (avg = null);
        const end = Date.now();
        let wh = 0;
        for (let i = 0; i < points.length; i++) {
          const [t, v] = points[i]!;
          const next = points[i + 1]?.[0] ?? end;
          wh += (v * (next - t)) / 3600e3;
        }
        const hours = (end - points[0]![0]) / 3600e3;
        avg = hours > 0.25 ? { w: wh / hours, hours } : null;
      })
      .catch(() => {});
  });

  // Prix moyen du kWh pour un appareil allumé en continu, d'après le contrat saisi sur la page Électricité
  let price = $state(0.2);
  $effect(() => {
    get<{ settings: { option?: string | null; hc: Array<[string, string]>; hcWinter?: Array<[string, string]> | null; prices: { base: number; hp: number; hc: number } } }>("/api/tariffs")
      .then(({ settings: s }) => {
        const m = new Date().getMonth() + 1;
        const slots = s.hcWinter?.length && (m >= 11 || m <= 3) ? s.hcWinter : s.hc;
        const mins = (x: string) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
        const hcH = slots.reduce((a, [f, t]) => a + (((mins(t) - mins(f)) % 1440) + 1440) % 1440, 0) / 60;
        price = s.option === "hc" ? (hcH * s.prices.hc + (24 - hcH) * s.prices.hp) / 24 : s.prices.base;
      })
      .catch(() => {});
  });

  const basis = $derived(avg?.w ?? watts);
  const yearly = $derived(basis !== null ? (basis * 8760 * price) / 1000 : null);

  // Couleur de l'anneau, comme la Fibaro Wall Plug : bleu au repos, vert, jaune, orange, rouge, violet à pleine charge
  const RING: Array<[number, [number, number, number]]> = [
    [0, [70, 130, 230]],
    [100, [40, 170, 200]],
    [200, [60, 190, 90]],
    [400, [230, 200, 40]],
    [1000, [245, 140, 40]],
    [1800, [225, 50, 50]],
    [2500, [140, 60, 200]],
  ];
  function ring(w: number): string {
    let i = 0;
    while (i < RING.length - 2 && w > RING[i + 1]![0]) i++;
    const [w0, c0] = RING[i]!;
    const [w1, c1] = RING[i + 1]!;
    const k = Math.max(0, Math.min(1, (w - w0) / (w1 - w0)));
    const c = c0.map((v, j) => Math.round(v + (c1[j]! - v) * k));
    return `rgb(${c[0]} ${c[1]} ${c[2]})`;
  }
  const ringColor = $derived(on === false || watts === null ? "var(--line-2)" : ring(watts));
  const fmtW = (w: number) => (w >= 1000 ? (w / 1000).toLocaleString(locale, { maximumFractionDigits: 2 }) : w < 10 ? w.toLocaleString(locale, { maximumFractionDigits: 1 }) : Math.round(w).toLocaleString(locale));
  const eur = (v: number) => `${Math.round(v).toLocaleString(locale)} €`;

  // Couper ne demande une confirmation que si l'appareil est réglé ainsi (« Demander une confirmation avant de couper »).
  let confirmOff = $state(false);
  let busy = $state(false);
  async function power(v: boolean) {
    busy = true;
    try {
      await post(`/api/devices/${device.id}/command`, { action: "power", value: v, confirm: true });
      toast(v ? tr("{name} allumée", { name: device.name }) : tr("{name} coupée", { name: device.name }), "ok");
      confirmOff = false;
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      busy = false;
    }
  }
  const lastAt = $derived(Math.max(0, ...Object.values(at)));
</script>

<div class="plug">
  <!-- La prise, dessinée : boîtier, anneau lumineux couleur de la consommation, alvéoles et broche de terre -->
  <svg class="draw" viewBox="0 0 200 200" width="180" height="180" role="img" aria-label={on === false ? tr("Prise coupée") : tr("Prise allumée")}>
    <defs>
      <radialGradient id="body-{device.id}" cx="40%" cy="35%" r="75%">
        <stop offset="0%" stop-color="#ffffff" />
        <stop offset="100%" stop-color="#d9dee5" />
      </radialGradient>
      <radialGradient id="face-{device.id}" cx="45%" cy="40%" r="70%">
        <stop offset="0%" stop-color="#fbfcfd" />
        <stop offset="100%" stop-color="#e6eaef" />
      </radialGradient>
      <filter id="glow-{device.id}" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur stdDeviation="5" />
      </filter>
    </defs>
    <circle cx="100" cy="100" r="92" fill="url(#body-{device.id})" stroke="#c3cad3" stroke-width="2" />
    {#if on !== false && watts !== null}
      <circle cx="100" cy="100" r="74" fill="none" stroke={ringColor} stroke-width="12" filter="url(#glow-{device.id})" opacity="0.75" />
    {/if}
    <circle cx="100" cy="100" r="74" fill="none" stroke={ringColor} stroke-width="9" />
    <circle cx="100" cy="100" r="66" fill="url(#face-{device.id})" stroke="#cfd5dc" stroke-width="1.5" />
    <circle cx="100" cy="52" r="8.5" fill="#cfd4da" stroke="#9aa3ad" stroke-width="1.5" />
    <circle cx="97" cy="49" r="3" fill="#ffffff" opacity="0.8" />
    <circle cx="72" cy="104" r="11" fill="#1d232b" />
    <circle cx="128" cy="104" r="11" fill="#1d232b" />
    <text x="100" y="150" text-anchor="middle" class="brand">NeoHome</text>
  </svg>

  <div class="live" class:off={on === false}>
    <span class="v num">{watts !== null ? fmtW(watts) : "–"}<small>{watts !== null && watts >= 1000 ? " kW" : " W"}</small></span>
    <span class="now"><i class:pulse={on !== false && watts !== null}></i>{tr("consommation en direct")}</span>
  </div>

  <span class="state" class:off={on === false}>{on === null ? tr("État inconnu") : on ? tr("Allumée") : tr("Coupée")}</span>

  <div class="stats">
    <div><span>{tr("Moy. 24 h")}</span><b class="num">{avg ? `${fmtW(avg.w)} W` : "…"}</b></div>
    <div><span>{tr("Sur un an")}</span><b class="num">{yearly !== null ? `≈ ${eur(yearly)}` : "…"}</b></div>
    <div><span>{tr("Compteur")}</span><b class="num">{kwh !== null ? `${kwh.toLocaleString(locale, { maximumFractionDigits: 2 })} kWh` : "–"}</b></div>
  </div>

  <div class="onoff" role="group" aria-label={tr("Alimentation")}>
    <button class="on" class:active={on === true} disabled={busy || on === true} onclick={() => power(true)}><Power size={15} /> ON</button>
    <button class="off" class:active={on === false} disabled={busy || on === false} onclick={() => (device.critical ? (confirmOff = true) : power(false))}><Power size={15} /> OFF</button>
  </div>
  {#if confirmOff}
    <div class="confirm">
      <span>{tr("Couper l'alimentation de {name} ?", { name: device.name })}</span>
      <button class="btn small danger" disabled={busy} onclick={() => power(false)}>{tr("Oui, couper")}</button>
      <button class="btn small ghost" disabled={busy} onclick={() => (confirmOff = false)}>{tr("Annuler")}</button>
    </div>
  {/if}

  <p class="foot">
    {avg ? tr("Coût : moyenne {v} × {v2} c€/kWh", { v: avg.hours < 23 ? tr("sur {hours} h", { hours: Math.round(avg.hours) }) : tr("des dernières 24 h"), v2: (price * 100).toFixed(1).replace(".", ",") }) : tr("Coût calculé sur la puissance du moment")}{lastAt ? tr(" · mesuré {lastAt}", { lastAt: ago(lastAt) }) : ""}
  </p>
</div>

<style>
  .plug {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    height: 100%;
  }
  .draw {
    filter: drop-shadow(0 6px 14px rgb(0 0 0 / 25%));
  }
  .brand {
    font: 700 10px var(--body);
    letter-spacing: 0.12em;
    fill: #9aa3ad;
  }
  .live {
    display: grid;
    justify-items: center;
    gap: 2px;
  }
  .live .v {
    font: 700 40px var(--display);
    letter-spacing: -1px;
    line-height: 1;
    color: var(--ink);
  }
  .live small {
    font-size: 16px;
    color: var(--ink-2);
    letter-spacing: 0;
  }
  .live.off .v {
    color: var(--ink-3);
  }
  .now {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.75rem;
    color: var(--ink-3);
  }
  .now i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--ink-3);
  }
  .now i.pulse {
    background: var(--moss);
    animation: pulse 1.6s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .now i.pulse {
      animation: none;
    }
  }
  .onoff {
    margin-top: auto;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    width: 100%;
    max-width: 240px;
  }
  .onoff button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 9px 0;
    border-radius: 12px;
    border: 1px solid var(--line-2);
    background: var(--panel-2);
    color: var(--ink-2);
    font: 800 14px var(--body);
    letter-spacing: 0.06em;
    cursor: pointer;
  }
  .onoff button:disabled {
    cursor: default;
  }
  .onoff .on.active {
    background: var(--moss);
    border-color: var(--moss);
    color: #fff;
  }
  .onoff .off.active {
    background: var(--alert);
    border-color: var(--alert);
    color: #fff;
  }
  .onoff button:not(.active):not(:disabled):hover {
    border-color: var(--ink-3);
    color: var(--ink);
  }
  .state {
    font-size: 0.8rem;
    font-weight: 700;
    padding: 3px 12px;
    border-radius: 999px;
    background: var(--amber-soft);
    color: var(--amber);
  }
  .state.off {
    background: var(--bg-2);
    color: var(--ink-3);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    width: 100%;
    text-align: center;
  }
  .stats div {
    display: grid;
    gap: 2px;
    padding: 6px 4px;
    border-radius: 10px;
    background: var(--panel-2);
  }
  .stats span {
    font-size: 0.7rem;
    color: var(--ink-3);
  }
  .stats b {
    font-size: 0.9rem;
  }
  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font-size: 0.85rem;
  }
  .foot {
    margin: 0;
    font-size: 0.75rem;
    color: var(--ink-3);
    text-align: center;
  }
</style>
