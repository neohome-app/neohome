<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Glasses, Hourglass, Sunrise, Sunset } from "@lucide/svelte";
  import type { Snippet } from "svelte";
  import { deg, thermal, time } from "../lib/format";
  import { moonLight, moonPath, moonPhase, nextPhase } from "../lib/moon";
  import { hm, wxIcon, wxLabel, type Wx } from "../lib/weather";

  /** Les trois bandeaux du haut de la météo : maintenant, soleil, lune (comme sur la télé). */
  let { w, day = 0, lead }: { w: Wx; day?: number; lead?: Snippet } = $props();

  const today = $derived(w.daily[0]);
  const d = $derived(w.daily[day] ?? today);
  const prev = $derived(w.daily[day - 1]);
  const delta = $derived(d?.daylight != null && prev?.daylight != null ? Math.round((d.daylight - prev.daylight) / 60) : null);
  const mt = $derived((d ? new Date(d.date + "T12:00").getTime() : Date.now()));
  const short = (t: number) => new Date(t).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });
  const dm = (t: number) => new Date(t).toLocaleDateString(locale, { day: "numeric", month: "short" });
  const R = 30;
  const Now = $derived(wxIcon(w.current.code, w.current.isDay));
  const facts = $derived(
    [
      w.current.apparent != null ? tr("Ressenti {v}", { v: deg(w.current.apparent, 0) }) : null,
      w.current.humidity != null ? tr("Humidité {v} %", { v: w.current.humidity }) : null,
      today ? tr("Min {a} · Max {b}", { a: deg(today.tmin, 0), b: deg(today.tmax, 0) }) : null,
    ].filter(Boolean).join(" · "),
  );
  const air = $derived(
    [
      w.current.wind != null ? tr("Vent {v} km/h", { v: Math.round(w.current.wind) }) + (w.current.gust ? tr(", rafales {g}", { g: Math.round(w.current.gust) }) : "") : null,
      w.current.pressure != null ? `${Math.round(w.current.pressure)} hPa` : null,
    ].filter(Boolean).join(" · "),
  );
</script>

<div class="wxc" class:lead={!!lead}>
  {@render lead?.()}
  <section class="card now" style:--c={thermal(w.current.temp)} aria-label={tr("Maintenant")}>
    <h3>{tr("Maintenant")}</h3>
    <div class="nowrow">
      <span class="ico"><Now size={52} strokeWidth={1.6} /></span>
      <div>
        <span class="t num">{deg(w.current.temp, 0)}</span>
        <b class="lab">{wxLabel(w.current.code)}</b>
      </div>
    </div>
    {#if facts}<p class="sub">{facts}</p>{/if}
    {#if air}<p class="sub">{air}</p>{/if}
  </section>

  <section class="card" aria-label={tr("Soleil")}>
    <h3>{tr("Soleil")}{#if day > 0}<small> · {short(mt)}</small>{/if}</h3>
    <ul class="lines">
      <li><Sunrise size={18} /><span>{tr("Lever")}</span><b class="num">{d?.sunrise ? time(d.sunrise) : "–"}</b></li>
      <li><Sunset size={18} /><span>{tr("Coucher")}</span><b class="num">{d?.sunset ? time(d.sunset) : "–"}</b></li>
      <li>
        <Hourglass size={18} /><span>{tr("Jour")}</span>
        <b class="num">{d?.daylight != null ? hm(d.daylight) : "–"}{#if delta !== null}<small class:up={delta >= 0}> {delta >= 0 ? "+" : "−"}{Math.abs(delta)} min</small>{/if}</b>
      </li>
      {#if d?.uv != null}<li><Glasses size={18} /><span>{tr("UV max")}</span><b class="num">{Math.round(d.uv)}</b></li>{/if}
    </ul>
  </section>

  <section class="card" aria-label={tr("Lune")}>
    <h3>{tr("Lune")}</h3>
    <div class="moonrow">
      <svg width={R * 2} height={R * 2} viewBox="0 0 {R * 2} {R * 2}" aria-hidden="true">
        <circle cx={R} cy={R} r={R} class="dark" />
        <path d={moonPath(mt, R)} class="lit" />
      </svg>
      <div>
        <b class="phase">{moonPhase(mt)}</b>
        <span class="sub">{tr("Éclairée à {v} %", { v: Math.round(moonLight(mt) * 100) })}</span>
      </div>
    </div>
    <ul class="lines">
      <li><span class="dot full"></span><span>{tr("Pleine lune")}</span><b title={short(nextPhase(mt, 0.5))}>{dm(nextPhase(mt, 0.5))}</b></li>
      <li><span class="dot"></span><span>{tr("Nouvelle lune")}</span><b title={short(nextPhase(mt, 0))}>{dm(nextPhase(mt, 0))}</b></li>
    </ul>
  </section>
</div>

<style>
  .wxc {
    display: grid;
    grid-template-columns: 1.3fr 1fr 1fr;
    gap: 14px;
  }
  .wxc.lead {
    grid-template-columns: 0.9fr 1.3fr 1fr 1fr;
  }
  .wxc :global(.card) {
    padding: 16px 18px;
    border-radius: var(--r-l);
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: var(--shadow-1);
    min-width: 0;
  }
  .wxc :global(.card h3) {
    margin: 0 0 8px;
    font-size: 0.92rem;
    color: var(--ink-2);
    font-weight: 700;
  }
  h3 small {
    font-weight: 600;
    color: var(--ink-3);
  }
  .now {
    background: linear-gradient(135deg, color-mix(in srgb, var(--c) 18%, var(--panel)), var(--panel) 70%);
  }
  .nowrow,
  .moonrow {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .ico {
    color: var(--c);
    display: flex;
  }
  .t {
    display: block;
    font-size: 3.2rem;
    font-weight: 800;
    line-height: 1;
    color: var(--c);
  }
  .lab {
    font-size: 1.02rem;
  }
  .sub {
    margin: 6px 0 0;
    color: var(--ink-2);
    font-size: 0.88rem;
    display: block;
  }
  .lines {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 7px;
  }
  .moonrow + .lines {
    margin-top: 12px;
  }
  .lines li {
    display: grid;
    grid-template-columns: 22px 1fr auto;
    align-items: center;
    gap: 8px;
    color: var(--ink-3);
  }
  .lines span {
    color: var(--ink-2);
  }
  .lines b {
    color: var(--ink);
    white-space: nowrap;
  }
  .lines b small {
    color: var(--ink-3);
    font-weight: 600;
    text-transform: none;
  }
  .lines b small.up {
    color: #f0b440;
  }
  .phase {
    display: block;
    font-size: 1.08rem;
  }
  .dark {
    fill: color-mix(in srgb, var(--ink) 12%, transparent);
  }
  .lit {
    fill: #f4e3a6;
    filter: drop-shadow(0 0 6px rgba(244, 227, 166, 0.45));
  }
  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 1.5px solid var(--ink-3);
    justify-self: center;
  }
  .dot.full {
    background: #f4e3a6;
    border-color: #e2c770;
  }
  @media (max-width: 1000px) {
    .wxc.lead {
      grid-template-columns: 1fr 1.3fr;
    }
  }
  @media (max-width: 860px) {
    .wxc {
      grid-template-columns: 1fr 1fr;
    }
    .wxc:not(.lead) .now {
      grid-column: 1 / -1;
    }
  }
  /* Téléphone : maintenant (et dedans) en entier, soleil et lune côte à côte. */
  @media (max-width: 520px) {
    .wxc,
    .wxc.lead {
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .now,
    .wxc :global(.card:first-child) {
      grid-column: 1 / -1;
    }
    .wxc :global(.card) {
      padding: 14px;
    }
    .lines {
      font-size: 0.84rem;
      gap: 6px;
    }
    .lines li {
      grid-template-columns: 16px 1fr auto;
      gap: 6px;
    }
    .lines span {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .moonrow {
      gap: 10px;
    }
    .moonrow svg {
      width: 42px;
      height: 42px;
      flex: none;
    }
    .phase {
      font-size: 0.92rem;
    }
    .t {
      font-size: 2.8rem;
    }
  }
</style>
