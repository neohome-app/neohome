<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Flame, Zap } from "@lucide/svelte";
  import { hasBoiler } from "../lib/house";
  import { route } from "../lib/router.svelte";
  import { app } from "../lib/state.svelte";

  /**
   * « Énergie » : l'électricité pour tout le monde ; la chaudière seulement si la maison en a une
   * (une maison sans chauffage déclaré n'entend jamais parler de fioul ni de brûleur).
   */
  const boiler = $derived(hasBoiler(app.home));
  const here = $derived(route.parts[0]);
</script>

<div class="head">
  <h1>{tr("Énergie")}</h1>
  {#if boiler}
    <nav class="tabs" aria-label={tr("Énergie")}>
      <a href="#/electricite" aria-current={here === "electricite" ? "page" : undefined}><Zap size={16} /> {tr("Électricité")}</a>
      <a href="#/energie" aria-current={here === "energie" ? "page" : undefined}><Flame size={16} /> {tr("Chaudière")}</a>
    </nav>
  {/if}
</div>

<style>
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 8px;
  }
  .head h1 {
    margin: 0;
  }
  .tabs {
    display: inline-flex;
    padding: 4px;
    gap: 4px;
    border-radius: 999px;
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .tabs a {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 14px;
    border-radius: 999px;
    color: var(--ink-2);
    text-decoration: none;
    font-weight: 700;
    font-size: 0.9rem;
  }
  .tabs a[aria-current="page"] {
    background: var(--panel);
    color: var(--ink);
    box-shadow: var(--shadow-1);
  }
</style>
