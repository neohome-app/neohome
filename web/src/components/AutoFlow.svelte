<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Activity, ArrowRight, Bell, Blinds, Braces, CalendarDays, Check, Clock, CornerDownRight, Flame, Gauge, GitBranch, House, Lightbulb, Power, Sparkles, Sun, Thermometer, Timer, Zap } from "@lucide/svelte";
  import { flow, itemOk, liveText, passes, type Automation, type Catalog, type FlowIcon, type FlowItem, type Live } from "../lib/automation";

  /**
   * Un scénario en un coup d'œil : Quand → Si → Alors. Les appareils qui partagent la même règle
   * sont regroupés en pastilles, avec leur valeur du moment quand on la connaît.
   */
  type Draft = Pick<Automation, "trigger" | "conditions" | "actions"> & Partial<Pick<Automation, "extraTriggers" | "elseActions" | "match">>;
  let { a, cat, live = null, showElse = true }: { a: Draft; cat: Catalog | null; live?: Live | null; showElse?: boolean } = $props();

  const ICON: Record<FlowIcon, typeof Clock> = { temp: Thermometer, gauge: Gauge, clock: Clock, sun: Sun, home: House, state: Activity, tempo: Zap, power: Power, bell: Bell, scene: Sparkles, heat: Flame, wait: Timer, days: CalendarDays, expr: Braces, boiler: Flame, light: Lightbulb, cover: Blinds, if: GitBranch, else: CornerDownRight };
  const f = $derived(flow(a, cat));
  const oks = $derived(f.ifs.map((i) => itemOk(i, live, false)));
  /** Toutes les conditions (ou l'une, en « ou ») sont-elles remplies maintenant ? */
  const ready = $derived.by(() => {
    if (!f.ifs.length || !live) return null;
    if (f.any) return oks.some((o) => o === true) ? true : oks.every((o) => o === false) ? false : null;
    return oks.some((o) => o === false) ? false : oks.every((o) => o === true) ? true : null;
  });
</script>

{#snippet line(item: FlowItem, kind: "when" | "if" | "then", ok: boolean | null)}
  {@const I = ICON[item.icon]}
  {@const now = item.now ? liveText(item.now, live) : null}
  <li class="item" class:branch={item.icon === "if" || item.icon === "else"} title={item.title} style:margin-left={item.depth ? `${item.depth * 20}px` : undefined}>
    <span class="ic"><I size={17} /></span>
    <div class="body">
      <div class="txt">
        {#if item.swatch}<i class="swatch" style:background={item.swatch} aria-hidden="true"></i>{/if}{item.text}
        {#if kind === "if" && ok === true}<span class="mark yes" title={tr("Rempli en ce moment")}><Check size={14} /></span>{:else if kind === "if" && ok === false}<span class="mark no" title={tr("Pas rempli en ce moment")}>{tr("pas en ce moment")}</span>{/if}
      </div>
      {#if now}<div class="now">{tr("{now} en ce moment", { now })}</div>{/if}
      {#if item.chips.length}
        <div class="chips">
          {#each item.chips as c (c.label + (c.deviceId ?? ""))}
            {@const v = liveText(c, live)}
            {@const hit = item.test && c.deviceId && c.key ? passes(item.test, live?.values[c.deviceId]?.[c.key]) : null}
            <span class="chip" class:hit={kind === "when" && hit === true} class:yes={kind === "if" && hit === true} class:no={kind === "if" && hit === false}>{c.label}{#if v}<b>{v}</b>{/if}</span>
          {/each}
        </div>
      {/if}
    </div>
  </li>
{/snippet}

<div class="wrap">
<div class="flow" class:two={!f.ifs.length}>
  <div class="blk when">
    <span class="tag">{tr("Quand")}</span>
    <ul>
      {#each f.when as item, i (i)}
        {#if i > 0}<li class="sep">{tr("ou")}</li>{/if}
        {@render line(item, "when", null)}
      {/each}
    </ul>
  </div>
  {#if f.ifs.length}
    <span class="arrow"><ArrowRight size={18} /></span>
    <div class="blk if">
      <span class="tag">{tr("Si")}{#if f.ifs.length > 1}<small>{f.any ? tr("l'une suffit") : tr("tout à la fois")}</small>{/if}{#if ready === true}<em class="yes">{tr("c'est le cas")}</em>{:else if ready === false}<em>{tr("pas en ce moment")}</em>{/if}</span>
      <ul>
        {#each f.ifs as item, i (i)}
          {@render line(item, "if", oks[i] ?? null)}
        {/each}
      </ul>
    </div>
  {/if}
  <span class="arrow"><ArrowRight size={18} /></span>
  <div class="blk then">
    <span class="tag">{tr("Alors")}</span>
    <ul>
      {#each f.thens as item, i (i)}
        {@render line(item, "then", null)}
      {:else}
        <li class="faint">{tr("Aucune action pour l'instant")}</li>
      {/each}
    </ul>
    {#if showElse && f.elses.length}
      <span class="tag else">{tr("Sinon")}</span>
      <ul>
        {#each f.elses as item, i (i)}
          {@render line(item, "then", null)}
        {/each}
      </ul>
    {/if}
  </div>
</div>
</div>

<style>
  .swatch {
    display: inline-block;
    width: 0.85em;
    height: 0.85em;
    border-radius: 50%;
    margin-right: 6px;
    vertical-align: -0.08em;
    border: 1px solid rgb(27 36 48 / 20%);
  }
  .wrap {
    container-type: inline-size;
  }
  .flow {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1.25fr) auto minmax(0, 1fr);
    gap: 8px;
    align-items: stretch;
  }
  .flow.two {
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  }
  .blk {
    --tone: var(--glacier);
    --soft: var(--glacier-soft);
    border-radius: var(--r-m);
    padding: 10px 12px 12px;
    background: color-mix(in srgb, var(--soft) 55%, transparent);
    border: 1px solid color-mix(in srgb, var(--tone) 22%, transparent);
    display: grid;
    gap: 8px;
    align-content: start;
  }
  .blk.if {
    --tone: var(--amber);
    --soft: var(--amber-soft);
  }
  .blk.then {
    --tone: var(--moss);
    --soft: var(--moss-soft);
  }
  .tag {
    display: flex;
    align-items: baseline;
    gap: 8px;
    font-size: 0.74rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--tone);
  }
  .tag small,
  .tag em {
    font-weight: 600;
    font-style: normal;
    letter-spacing: 0;
    text-transform: none;
    color: var(--ink-3);
    font-size: 0.78rem;
  }
  .tag em {
    margin-left: auto;
  }
  .tag em.yes {
    color: var(--moss);
  }
  .tag.else {
    margin-top: 4px;
    color: var(--ink-3);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .item {
    display: flex;
    gap: 9px;
    align-items: flex-start;
  }
  /* « Si … » / « Sinon » au milieu des actions : la couleur du bloc « Si » de l'éditeur. */
  .item.branch .ic {
    background: color-mix(in srgb, var(--amber) 16%, transparent);
    color: var(--amber);
  }
  .item.branch .txt {
    color: var(--amber);
  }
  .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 9px;
    background: var(--soft);
    color: var(--tone);
  }
  .body {
    min-width: 0;
    display: grid;
    gap: 6px;
    padding-top: 4px;
  }
  .txt {
    font-weight: 600;
    line-height: 1.3;
  }
  .now {
    font-size: 0.86rem;
    color: var(--ink-3);
    margin-top: -4px;
  }
  .mark {
    display: inline-flex;
    align-items: center;
    vertical-align: -2px;
    margin-left: 4px;
    font-size: 0.78rem;
    font-weight: 600;
  }
  .mark.yes {
    color: var(--moss);
  }
  .mark.no {
    color: var(--ink-3);
  }
  .sep {
    font-size: 0.74rem;
    font-weight: 700;
    color: var(--ink-3);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    padding-left: 39px;
    margin: -3px 0;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .chip {
    display: inline-flex;
    gap: 6px;
    align-items: baseline;
    padding: 2px 9px;
    border-radius: 999px;
    font-size: 0.82rem;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--ink-2);
    white-space: nowrap;
  }
  .chip b {
    color: var(--ink);
    font-variant-numeric: tabular-nums;
  }
  .chip.hit {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .chip.yes b {
    color: var(--moss);
  }
  .chip.no {
    border-color: color-mix(in srgb, var(--amber) 55%, var(--line));
  }
  .chip.no b {
    color: var(--amber);
  }
  .arrow {
    align-self: center;
    color: var(--ink-3);
    display: grid;
  }
  /* Carte étroite (téléphone, colonne) : les blocs s'empilent, flèches vers le bas. */
  @container (max-width: 620px) {
    .flow,
    .flow.two {
      grid-template-columns: 1fr;
      gap: 4px;
    }
    .arrow {
      justify-self: center;
      transform: rotate(90deg);
    }
  }
</style>
