<script lang="ts" module>
  import type { Component } from "svelte";
  export interface AddItem {
    id: string;
    label: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    icon: Component<any>;
    /** Famille (titre au-dessus du groupe). */
    group?: string;
    /** Couleur de la famille (variable CSS : `var(--amber)`…). */
    tone?: string;
  }
</script>

<script lang="ts">
  import { Plus } from "@lucide/svelte";

  /**
   * « ＋ Ajouter un bloc » façon Jeedom : un seul bouton visible, qui ouvre la liste de ce qu'on peut ajouter,
   * rangée par familles (Actions, Contrôle…). Échap ou un clic ailleurs la referme.
   */
  let { label, items, onpick }: { label: string; items: AddItem[]; onpick: (id: string) => void } = $props();
  let open = $state(false);
  let root: HTMLDivElement | undefined = $state();
  let menu: HTMLDivElement | undefined = $state();
  const groups = $derived([...new Set(items.map((i) => i.group ?? ""))].map((g) => ({ name: g, items: items.filter((i) => (i.group ?? "") === g) })));

  function pick(id: string) {
    open = false;
    onpick(id);
  }
  // Le menu ouvert reste visible : la page défile au besoin (au-dessus de la barre Annuler / Enregistrer).
  $effect(() => {
    if (open && menu) menu.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
  $effect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (root && !root.contains(e.target as Node)) open = false;
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") open = false;
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  });
</script>

<div class="add" bind:this={root}>
  <button class="btn small plus" aria-expanded={open} aria-haspopup="true" onclick={() => (open = !open)}><Plus /> {label}</button>
  {#if open}
    <div class="menu" role="menu" aria-label={label} bind:this={menu}>
      {#each groups as g (g.name)}
        <div class="group">
          {#if g.name}<span class="gname">{g.name}</span>{/if}
          <div class="opts">
            {#each g.items as it (it.id)}
              {@const I = it.icon}
              <button class="opt" role="menuitem" style:--tone={it.tone ?? "var(--ink-2)"} onclick={() => pick(it.id)}><span class="ic"><I size={16} /></span>{it.label}</button>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .add {
    position: relative;
    display: inline-block;
  }
  .plus {
    font-weight: 700;
  }
  .menu {
    position: absolute;
    z-index: 30;
    top: calc(100% + 6px);
    left: 0;
    width: min(440px, calc(100vw - 32px));
    padding: 12px;
    display: grid;
    gap: 10px;
    background: var(--panel);
    border: 1px solid var(--line-2);
    border-radius: var(--r-m);
    box-shadow: 0 12px 32px rgb(0 0 0 / 18%);
    scroll-margin-bottom: 190px;
  }
  .group {
    display: grid;
    gap: 6px;
  }
  .gname {
    font: 700 0.75rem var(--body);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-3);
  }
  .opts {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
    gap: 6px;
  }
  .opt {
    display: flex;
    gap: 8px;
    align-items: center;
    text-align: left;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--panel-2);
    color: var(--ink);
    font-weight: 600;
    cursor: pointer;
  }
  .opt:hover,
  .opt:focus-visible {
    border-color: var(--tone);
  }
  .opt .ic {
    flex: none;
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 8px;
    background: color-mix(in srgb, var(--tone) 15%, transparent);
    color: var(--tone);
  }
</style>
