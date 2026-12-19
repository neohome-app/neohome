<script lang="ts">
  import { tr } from "../lib/i18n";
  import { ChevronRight, House } from "@lucide/svelte";
  import { moreItems } from "../lib/moreItems";
  import { houses } from "../lib/houses.svelte";
  import { app, isAdmin } from "../lib/state.svelte";

  /** « Plus » : tout ce qui n'a pas sa place dans les six entrées du menu, en tuiles. */
  const items = $derived(moreItems());
</script>

<h1>{tr("Plus")}</h1>

<div class="tiles">
  {#each items as i (i.href)}
    <a class="tile" href={i.href}>
      <span class="glyph"><i.icon size={22} /></span>
      <span class="txt"><b>{i.label}</b><small>{i.sub}</small></span>
      <ChevronRight size={18} />
    </a>
  {/each}
</div>

{#if houses.list.length}
  <h2 class="section-head">{tr("Mes autres maisons")}</h2>
  <div class="tiles">
    {#each houses.list as h (h.url)}
      <a class="tile" href={h.url}>
        <span class="glyph"><House size={22} /></span>
        <span class="txt"><b>{h.name}</b><small>{tr("Ouvrir cette maison")}</small></span>
        <ChevronRight size={18} />
      </a>
    {/each}
  </div>
{/if}

<style>
  h1 {
    margin-bottom: 18px;
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
    gap: 12px;
    margin-bottom: 26px;
  }
  .tile {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 16px;
    border-radius: 20px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: var(--shadow-1);
    color: var(--ink);
    text-decoration: none;
    transition:
      border-color 0.2s ease,
      transform 0.12s ease;
  }
  .tile:hover {
    border-color: var(--line-2);
  }
  .tile:active {
    transform: scale(0.99);
  }
  .glyph {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 14px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .txt {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 2px;
  }
  .txt small {
    color: var(--ink-2);
    font-size: 0.82rem;
  }
  .tile > :global(svg:last-child) {
    color: var(--ink-3);
    flex: none;
  }
</style>
