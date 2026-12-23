<script lang="ts">
  import { tr } from "../lib/i18n";
  import { Check, ChevronsUpDown, House, Plus } from "@lucide/svelte";
  import { onMount } from "svelte";
  import { houseHost, houses, loadHouses } from "../lib/houses.svelte";
  import { app } from "../lib/state.svelte";

  /**
   * Le nom de la maison, en haut du menu : un clic montre mes autres maisons NeoHome et y emmène.
   * Chaque maison garde sa propre connexion ; on change de maison comme on change de page.
   */
  let open = $state(false);
  let root = $state<HTMLElement>();
  const here = $derived(app.home?.site.name || tr("Ma maison"));

  onMount(() => void loadHouses());

  function outside(e: MouseEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }
</script>

<svelte:window onclick={outside} onkeydown={(e) => e.key === "Escape" && (open = false)} />

<span class="switch" bind:this={root}>
  <button class="here" onclick={() => (open = !open)} aria-haspopup="menu" aria-expanded={open} aria-label={tr("Maison : {here}. Changer de maison", { here })}>
    <span class="name">{here}</span><ChevronsUpDown size={14} />
  </button>
  {#if open}
    <div class="menu" role="menu">
      <div class="head">{tr("Mes maisons")}</div>
      <div class="item current" role="menuitem" aria-current="true"><House size={18} /><span class="grow"><b>{here}</b><small>{tr("tu es ici")}</small></span><Check size={16} /></div>
      {#each houses.list as h (h.url)}
        <a class="item" role="menuitem" href={h.url}><House size={18} /><span class="grow"><b>{h.name}</b><small>{houseHost(h.url)}</small></span></a>
      {/each}
      <a class="item add" role="menuitem" href="#/reglages?onglet=compte" onclick={() => (open = false)}><Plus size={18} /><span class="grow">{houses.list.length ? tr("Gérer mes maisons") : tr("Ajouter une autre maison")}</span></a>
    </div>
  {/if}
</span>

<style>
  .switch {
    position: relative;
    display: block;
  }
  .here {
    display: flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    margin: 0 -6px;
    padding: 2px 6px;
    border: 0;
    border-radius: 8px;
    background: none;
    color: var(--ink-3);
    font: inherit;
    font-size: 0.82rem;
    cursor: pointer;
  }
  .here:hover,
  .here[aria-expanded="true"] {
    background: var(--bg-2);
    color: var(--ink);
  }
  .here:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 1px;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .menu {
    position: absolute;
    z-index: 30;
    top: calc(100% + 6px);
    left: -6px;
    width: 250px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: var(--panel);
    box-shadow: 0 14px 36px rgb(0 0 0 / 28%);
    display: grid;
    gap: 2px;
  }
  .head {
    padding: 6px 10px 4px;
    font-size: 0.74rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ink-3);
  }
  .item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 10px;
    border-radius: 10px;
    color: var(--ink);
    text-decoration: none;
    min-height: 44px;
  }
  a.item:hover {
    background: var(--bg-2);
  }
  a.item:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: -2px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .item b,
  .item small {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .item small {
    color: var(--ink-3);
    font-size: 0.78rem;
  }
  .current {
    color: var(--ink-2);
  }
  .add {
    color: var(--ink-2);
    font-weight: 600;
    border-top: 1px solid var(--line);
    border-radius: 0 0 10px 10px;
    margin-top: 4px;
  }
</style>
