<script lang="ts">
  import { ArrowDown, ArrowUp } from "@lucide/svelte";
  import Segmented from "./Segmented.svelte";
  import { get } from "../lib/api";
  import { dateTime, time } from "../lib/format";
  import { locale, tr } from "../lib/i18n";
  import { app } from "../lib/state.svelte";

  /**
   * Combien de fois le volet est monté et descendu : aujourd'hui, sur la période, jour par jour,
   * et ses dernières manœuvres. Compté par NeoHome d'après la position relevée, quel que soit
   * celui qui a donné l'ordre (télécommande, scénario, appli).
   */
  let { id }: { id: string } = $props();

  interface Move { t: number; dir: "up" | "down"; from: number; to: number }
  interface Report { today: { up: number; down: number }; total: { up: number; down: number }; days: Array<{ day: string; up: number; down: number }>; recent: Move[] }

  let range = $state<"7d" | "30d">("7d");
  let r = $state<Report | null>(null);
  let missing = $state(false);

  $effect(() => {
    const q = `/api/devices/${id}/moves?range=${range}`;
    void app.tick;
    get<Report>(q)
      .then((x) => ((r = x), (missing = false)))
      .catch(() => (missing = true));
  });

  const peak = $derived(Math.max(1, ...(r?.days ?? []).map((d) => Math.max(d.up, d.down))));
  const dayName = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(locale, range === "7d" ? { weekday: "short" } : { day: "numeric" });
  const moveText = (m: Move) =>
    m.dir === "up"
      ? m.to >= 100
        ? tr("Monté, ouvert en grand")
        : tr("Monté de {from} à {to} %", { from: m.from, to: m.to })
      : m.to <= 0
        ? tr("Descendu, fermé")
        : tr("Descendu de {from} à {to} %", { from: m.from, to: m.to });
  const when = (t: number) => (new Date(t).toDateString() === new Date().toDateString() ? tr("aujourd'hui à {time}", { time: time(t) }) : dateTime(t));
</script>

{#if !missing && r}
  <section class="panel pad moves">
    <div class="section-head wrap">
      <h2>{tr("Manœuvres")}</h2>
      <Segmented label={tr("Période")} value={range} onchange={(v) => (range = v)} options={[{ value: "7d", label: tr("Semaine") }, { value: "30d", label: tr("Mois") }]} />
    </div>

    <div class="counts">
      <div class="count">
        <small>{tr("Aujourd'hui")}</small>
        <span class="pair num"><span class="up"><ArrowUp size={16} />{r.today.up}</span><span class="down"><ArrowDown size={16} />{r.today.down}</span></span>
      </div>
      <div class="count">
        <small>{range === "7d" ? tr("Sur 7 jours") : tr("Sur 30 jours")}</small>
        <span class="pair num"><span class="up"><ArrowUp size={16} />{r.total.up}</span><span class="down"><ArrowDown size={16} />{r.total.down}</span></span>
      </div>
    </div>

    {#if r.total.up + r.total.down > 0}
      <div class="days" class:month={range === "30d"} role="img" aria-label={tr("{up} montées et {down} descentes sur la période", { up: r.total.up, down: r.total.down })}>
        {#each r.days as d (d.day)}
          <div class="day" title="{d.day} · ↑ {d.up} · ↓ {d.down}">
            <span class="bars"><span class="b up" style:height="{(d.up / peak) * 100}%"></span><span class="b down" style:height="{(d.down / peak) * 100}%"></span></span>
            <small>{dayName(d.day)}</small>
          </div>
        {/each}
      </div>
      <ul class="recent">
        {#each r.recent.slice(0, 6) as m (m.t)}
          <li><span class={m.dir}>{#if m.dir === "up"}<ArrowUp size={15} />{:else}<ArrowDown size={15} />{/if}</span><span class="grow">{moveText(m)}</span><span class="muted">{when(m.t)}</span></li>
        {/each}
      </ul>
    {:else}
      <p class="muted">{tr("Aucune manœuvre relevée sur cette période. Le compte commence le jour où le volet a été ajouté à NeoHome.")}</p>
    {/if}
  </section>
{/if}

<style>
  .moves {
    display: grid;
    gap: 14px;
    padding: 18px;
  }
  .moves h2 {
    margin: 0;
  }
  .wrap {
    flex-wrap: wrap;
    gap: 10px;
  }
  .counts {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 10px;
  }
  .count {
    display: grid;
    gap: 4px;
    padding: 10px 12px;
    border-radius: 14px;
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .count small {
    color: var(--ink-2);
  }
  .pair {
    display: flex;
    gap: 14px;
    font-size: 1.35rem;
    font-weight: 700;
  }
  .pair span,
  .recent li > span:first-child {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .up {
    color: #e8902c;
  }
  .down {
    color: #3f8fe0;
  }
  .days {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    gap: 6px;
    align-items: end;
    height: 92px;
  }
  .days.month {
    gap: 2px;
  }
  .day {
    display: grid;
    grid-template-rows: 1fr auto;
    justify-items: center;
    height: 100%;
    gap: 4px;
    min-width: 0;
  }
  .day small {
    font-size: 0.7rem;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .month .day small {
    font-size: 0.6rem;
  }
  .bars {
    display: flex;
    align-items: end;
    gap: 2px;
    height: 100%;
    width: 100%;
    justify-content: center;
  }
  .b {
    width: min(10px, 40%);
    min-height: 2px;
    border-radius: 3px 3px 1px 1px;
  }
  .b.up {
    background: #e8902c;
  }
  .b.down {
    background: #3f8fe0;
  }
  .recent {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 6px;
    font-size: 0.9rem;
  }
  .recent li {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
</style>
