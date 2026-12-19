<script lang="ts">
  import { tr } from "../lib/i18n";
  import { BatteryLow, ChevronRight, CircleCheck, Info, OctagonAlert, RefreshCw, TriangleAlert } from "@lucide/svelte";
  import { get } from "../lib/api";
  import { time } from "../lib/format";
  import { toast } from "../lib/state.svelte";
  import type { HealthItem, HealthLevel, HealthReport } from "../lib/types";

  let report = $state<HealthReport | null>(null);
  let loading = $state(false);

  async function load(manual = false) {
    loading = true;
    try {
      report = await get<HealthReport>("/api/health/report");
      if (manual) toast(tr("Vérification faite"), "ok");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      loading = false;
    }
  }
  $effect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  });

  const GROUPS: Array<{ id: HealthItem["group"]; label: string; empty: string }> = [
    { id: "appareils", label: tr("Appareils"), empty: tr("Tous les appareils répondent et aucune pile n'est faible.") },
    { id: "liaisons", label: tr("Liaisons"), empty: tr("Rien à signaler.") },
    { id: "systeme", label: tr("Système"), empty: tr("Rien à signaler.") },
  ];
  const ICON = { ok: CircleCheck, info: Info, warn: TriangleAlert, alert: OctagonAlert } as const;
  const PILL: Record<HealthLevel, string> = { ok: "ok", info: "", warn: "warn", alert: "bad" };
  const WORD: Record<HealthLevel, string> = { ok: "OK", info: tr("À savoir"), warn: tr("À regarder"), alert: tr("Urgent") };
  const items = (g: HealthItem["group"]) => report?.items.filter((i) => i.group === g) ?? [];
  const Banner = $derived(ICON[report?.level ?? "ok"]);
</script>

<header class="head">
  <div>
    <h1>{tr("Santé")}</h1>
    <p class="faint">{report ? tr("Vérifié à {at}", { at: time(report.at) }) : tr("Vérification…")}</p>
  </div>
  <button class="btn small" onclick={() => load(true)} disabled={loading}><RefreshCw /> {tr("Revérifier")}</button>
</header>

{#if report}
  <section class="banner panel lvl-{report.level}" aria-live="polite">
    <span class="big-icon"><Banner size={30} /></span>
    <div>
      <h2>{report.summary}</h2>
      <p class="muted">
        {#if report.issues === 0}{tr("Rien à faire pour l'instant.")}{:else}{tr("Le plus urgent est en haut de chaque liste, avec ce qu'il faut faire.")}{/if}
      </p>
    </div>
  </section>

  {#if report.batteries.length}
    <section class="block">
      <h2 class="section-head">{tr("Piles à changer au prochain passage")} <small>{tr("de la plus vide à la moins vide")}</small></h2>
      <div class="list">
        {#each report.batteries as b (b.deviceId + b.what)}
          <a class="row link" href="#/appareils/{b.deviceId}">
            <BatteryLow size={20} />
            <div class="grow">
              <div class="title">{b.name}</div>
              <div class="sub">{b.room} · {b.what}{b.rechargeable ? tr(" · à recharger (câble USB)") : ""}</div>
            </div>
            <span class="pill {b.urgent ? 'bad' : 'warn'}">{Math.round(b.value)} %</span>
          </a>
        {/each}
      </div>
    </section>
  {/if}

  {#each GROUPS as g (g.id)}
    <section class="block">
      <h2 class="section-head">{g.label}</h2>
      <div class="list">
        {#each items(g.id) as it (it.id)}
          {@const Icon = ICON[it.level]}
          <svelte:element this={it.href ? "a" : "div"} class="row item lvl-{it.level}" class:link={Boolean(it.href)} href={it.href}>
            <span class="ic"><Icon size={20} /></span>
            <div class="grow">
              <div class="title">{it.title}</div>
              <div class="sub">{it.detail}</div>
              {#if it.action}<div class="todo"><b>{tr("À faire :")}</b> {it.action}</div>{/if}
            </div>
            {#if it.level !== "ok"}<span class="pill {PILL[it.level]}">{WORD[it.level]}</span>{/if}
            {#if it.href}<ChevronRight size={18} class="chev" />{/if}
          </svelte:element>
        {:else}
          <div class="row item lvl-ok"><span class="ic"><CircleCheck size={20} /></span><div class="grow sub">{g.empty}</div></div>
        {/each}
      </div>
    </section>
  {/each}
{/if}

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    margin-bottom: 18px;
    flex-wrap: wrap;
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 18px 20px;
    margin-bottom: 22px;
  }
  .big-icon {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 16px;
    flex: none;
  }
  .banner.lvl-ok .big-icon {
    background: var(--moss-soft);
    color: var(--moss);
  }
  .banner.lvl-info .big-icon {
    background: var(--glacier-soft);
    color: var(--glacier);
  }
  .banner.lvl-warn .big-icon {
    background: var(--amber-soft);
    color: var(--amber);
  }
  .banner.lvl-alert .big-icon {
    background: var(--alert-soft);
    color: var(--alert);
  }
  .banner h2 {
    font-size: 1.35rem;
  }
  .block {
    margin-bottom: 22px;
  }
  .item {
    align-items: flex-start;
  }
  .link {
    text-decoration: none;
    color: inherit;
  }
  .link:hover {
    background: var(--panel-2);
  }
  .ic {
    display: grid;
    place-items: center;
    margin-top: 1px;
    color: var(--ink-3);
  }
  .lvl-ok .ic {
    color: var(--moss);
  }
  .lvl-info .ic {
    color: var(--glacier);
  }
  .lvl-warn .ic {
    color: var(--amber);
  }
  .lvl-alert .ic {
    color: var(--alert);
  }
  .todo {
    margin-top: 6px;
    font-size: 0.9rem;
  }
  .item :global(.chev) {
    color: var(--ink-3);
    flex: none;
    align-self: center;
  }
  @media (max-width: 640px) {
    .item .pill {
      display: none;
    }
  }
</style>
