<script lang="ts">
  import { tr } from "../lib/i18n";
  import { deg, thermal } from "../lib/format";

  /** Cadran : arc de 5 à 30 °C, la température mesurée en couleur, la consigne en repère. */
  let { temperature, setpoint, size = 200, heating = false, dim = false }: { temperature: number | null; setpoint: number | null; size?: number; heating?: boolean; dim?: boolean } = $props();
  const MIN = 5;
  const MAX = 30;
  const START = 135;
  const SWEEP = 270;
  const r = 84;
  const pt = (v: number) => {
    const a = ((START + ((Math.max(MIN, Math.min(MAX, v)) - MIN) / (MAX - MIN)) * SWEEP) * Math.PI) / 180;
    return [100 + r * Math.cos(a), 100 + r * Math.sin(a)];
  };
  const arc = (from: number, to: number) => {
    const [x0, y0] = pt(from);
    const [x1, y1] = pt(to);
    const large = ((to - from) / (MAX - MIN)) * SWEEP > 180 ? 1 : 0;
    return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
  };
  const color = $derived(dim ? "var(--ink-3)" : thermal(temperature));
</script>

<svg viewBox="0 0 200 200" width={size} height={size} aria-hidden="true">
  <path d={arc(MIN, MAX)} fill="none" stroke="var(--line)" stroke-width="12" stroke-linecap="round" />
  {#if typeof temperature === "number"}
    <path d={arc(MIN, Math.max(MIN + 0.2, temperature))} fill="none" stroke={color} stroke-width="12" stroke-linecap="round" />
  {/if}
  {#if typeof setpoint === "number"}
    {@const [x, y] = pt(setpoint)}
    <circle cx={x} cy={y} r="9" fill="var(--panel-solid, var(--panel))" stroke="var(--ember)" stroke-width="4" />
  {/if}
  <text x="100" y="104" text-anchor="middle" class="t" fill={dim ? "var(--ink-3)" : "var(--ink)"}>{typeof temperature === "number" ? deg(temperature).replace("°", "") : "–"}</text>
  <text x="100" y="132" text-anchor="middle" class="u" fill="var(--ink-2)">{heating ? tr("chauffe") : "°C"}</text>
  {#if typeof setpoint === "number"}
    <text x="100" y="176" text-anchor="middle" class="s" fill="var(--ember)">{tr("consigne {setpoint}", { setpoint: deg(setpoint) })}</text>
  {/if}
</svg>

<style>
  .t {
    font-family: var(--display);
    font-weight: 700;
    font-size: 46px;
    letter-spacing: -2px;
  }
  .u {
    font-family: var(--body);
    font-size: 14px;
    font-weight: 700;
  }
  .s {
    font-family: var(--body);
    font-size: 13px;
    font-weight: 700;
  }
</style>
