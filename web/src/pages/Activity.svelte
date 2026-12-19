<script lang="ts">
  import { tr, locale } from "../lib/i18n";
  import { Bell, Check, History, House, Sparkles, SlidersHorizontal, Thermometer, TriangleAlert, Minus, UserRound } from "@lucide/svelte";
  import Segmented from "../components/Segmented.svelte";
  import { get } from "../lib/api";
  import { app, toast } from "../lib/state.svelte";

  type Item = { at: number; kind: "command" | "automation" | "alert" | "mode" | "heating" | "account"; status: "ok" | "error" | "skipped" | "info"; title: string; why: string; link?: string };
  let items = $state<Item[] | null>(null);
  let days = $state<"1" | "3" | "7">("1");
  let filter = $state<"all" | "command" | "automation" | "alert" | "account">("all");

  async function load() {
    try {
      items = await get<Item[]>(`/api/activity?days=${days}`);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  }
  $effect(() => {
    void days;
    void app.tick;
    void load();
  });

  const shown = $derived((items ?? []).filter((i) => filter === "all" || i.kind === filter || (filter === "command" && (i.kind === "mode" || i.kind === "heating"))));
  const groups = $derived.by(() => {
    const out: Array<[string, Item[]]> = [];
    for (const i of shown) {
      const d = new Date(i.at).toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });
      const last = out.at(-1);
      if (last && last[0] === d) last[1].push(i);
      else out.push([d, [i]]);
    }
    return out;
  });
  const ICON = { command: SlidersHorizontal, automation: Sparkles, alert: Bell, mode: House, heating: Thermometer, account: UserRound };
  const hm = (t: number) => new Date(t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
</script>

<header class="page-head">
  <h1><History size={26} /> {tr("Activité")}</h1>
  <p class="muted">{tr("Tout ce qui s'est passé dans la maison, et pourquoi.")}</p>
</header>

<div class="bar">
  <Segmented label={tr("Période")} value={days} onchange={(v) => (days = v)} options={[{ value: "1", label: "24 h" }, { value: "3", label: tr("3 jours") }, { value: "7", label: tr("Semaine") }]} />
  <Segmented label={tr("Type")} value={filter} onchange={(v) => (filter = v)} options={[{ value: "all", label: tr("Tout") }, { value: "command", label: tr("Réglages") }, { value: "automation", label: tr("Scénarios") }, { value: "alert", label: tr("Alertes") }, { value: "account", label: tr("Comptes") }]} />
</div>

{#if !items}
  <p class="muted">{tr("Chargement…")}</p>
{:else if !shown.length}
  <p class="muted empty">{tr("Rien sur cette période.")}</p>
{:else}
  {#each groups as [day, list] (day)}
    <h2 class="day">{day}</h2>
    <div class="list">
      {#each list as i, k (i.at + i.title + k)}
        {@const I = ICON[i.kind]}
        <svelte:element this={i.link ? "a" : "div"} class="row it {i.status}" href={i.link}>
          <span class="ic"><I size={18} /></span>
          <div class="grow">
            <div class="title">{i.title}</div>
            <div class="sub">{i.why}</div>
          </div>
          <span class="st" aria-label={i.status}>{#if i.status === "ok"}<Check size={16} />{:else if i.status === "error"}<TriangleAlert size={16} />{:else if i.status === "skipped"}<Minus size={16} />{/if}</span>
          <span class="faint t">{hm(i.at)}</span>
        </svelte:element>
      {/each}
    </div>
  {/each}
{/if}

<style>
  .page-head h1 {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  .bar {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }
  .day {
    font-size: 0.95rem;
    color: var(--ink-2);
    margin: 18px 0 8px;
  }
  .day::first-letter {
    text-transform: uppercase;
  }
  .it {
    display: flex;
    gap: 12px;
    align-items: center;
    text-decoration: none;
    color: inherit;
  }
  .ic {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: var(--bg-2);
    color: var(--ink-2);
    flex: none;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .st {
    display: inline-flex;
  }
  .ok .st {
    color: var(--moss);
  }
  .error .st,
  .error .ic {
    color: var(--alert);
  }
  .skipped {
    opacity: 0.7;
  }
  .t {
    font-size: 0.85rem;
    font-variant-numeric: tabular-nums;
  }
  .empty {
    padding: 40px 0;
    text-align: center;
  }
</style>
