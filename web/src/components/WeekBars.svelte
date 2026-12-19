<script lang="ts">
  import { tr } from "../lib/i18n";
  import { COLORS, DAY_SHORT, LABELS, segments, type Program } from "../lib/heating";

  let { program, onday }: { program: Program; onday?: (day: number) => void } = $props();
  const pct = (m: number) => `${(m / 1440) * 100}%`;
  const hh = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
</script>

<div class="week">
  <div class="scale" aria-hidden="true"><span></span>{#each [0, 6, 12, 18, 24] as h (h)}<i style:left={pct(h * 60)}>{h} h</i>{/each}</div>
  {#each [1, 2, 3, 4, 5, 6, 7] as d (d)}
    <button class="day" onclick={() => onday?.(d)} disabled={!onday} aria-label={tr("Modifier le {v}", { v: DAY_SHORT[d - 1] })}>
      <span class="dn">{DAY_SHORT[d - 1]}</span>
      <span class="bar">
        {#each segments(program, d) as s (s.from)}
          <span class="seg" style:left={pct(s.from)} style:width={pct(s.to - s.from)} style:--c={COLORS[s.preset]} title="{hh(s.from)} – {hh(s.to)} : {LABELS[s.preset]}"></span>
        {/each}
      </span>
    </button>
  {/each}
</div>

<style>
  .week {
    display: grid;
    gap: 5px;
  }
  .scale {
    position: relative;
    height: 16px;
    margin-left: 44px;
    font-size: 0.72rem;
    color: var(--ink-3);
  }
  .scale i {
    position: absolute;
    transform: translateX(-50%);
    font-style: normal;
  }
  .scale i:first-of-type {
    transform: none;
  }
  .scale i:last-of-type {
    transform: translateX(-100%);
  }
  .day {
    display: flex;
    align-items: center;
    gap: 8px;
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .day:disabled {
    cursor: default;
  }
  .dn {
    width: 36px;
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--ink-2);
    text-align: left;
  }
  .bar {
    position: relative;
    flex: 1;
    height: 22px;
    border-radius: 7px;
    overflow: hidden;
    background: var(--bg-2);
  }
  .day:not(:disabled):hover .bar {
    outline: 2px solid var(--line-2);
  }
  .seg {
    position: absolute;
    top: 0;
    bottom: 0;
    background: color-mix(in srgb, var(--c) 75%, transparent);
    border-right: 1px solid var(--panel);
  }
</style>
