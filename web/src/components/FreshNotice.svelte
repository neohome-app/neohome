<script lang="ts">
  import { RefreshCw } from "@lucide/svelte";
  import { fresh, reloadNow } from "../lib/freshness.svelte";
  import { tr } from "../lib/i18n";

  /**
   * « NeoHome a été mis à jour » : affiché seulement quand la page n'a pas pu se recharger toute seule
   * (fenêtre ouverte, saisie en cours, ou rechargement resté sans effet). Voir lib/freshness.svelte.ts.
   *
   * Comme les messages (Toasts), c'est un « popover » : il vit dans la couche du dessus du navigateur,
   * sinon il passerait sous la fenêtre ouverte, qui est justement ce qui le fait apparaître. Une fenêtre
   * ouverte rend le reste de la page inactif, bouton compris : dans ce cas on ne montre pas de bouton.
   */
  let box = $state<HTMLElement | null>(null);
  const shown = $derived(fresh.state !== "ok");
  const button = $derived(fresh.state === "stuck" || fresh.busy !== "window");

  $effect(() => {
    void fresh.busy; // une fenêtre vient de s'ouvrir ou de se fermer : on repasse devant
    if (!box || !shown) return;
    try {
      if (box.matches(":popover-open")) box.hidePopover();
      box.showPopover();
    } catch {
      /* navigateur sans « popover » : le message reste dans la page */
    }
  });
</script>

{#if shown}
  <aside class="fresh" popover="manual" role="status" aria-live="polite" bind:this={box}>
    <div class="icon" aria-hidden="true"><RefreshCw size={20} /></div>
    <div class="text">
      <b>{tr("NeoHome a été mis à jour")}</b>
      <span>
        {#if fresh.state === "stuck"}
          {tr("Cette page affiche encore l'ancienne version.")}
        {:else if fresh.busy === "window"}
          {tr("Cette page se rechargera dès que la fenêtre ouverte sera fermée.")}
        {:else}
          {tr("Cette page se rechargera dès que tu auras fini ta saisie.")}
        {/if}
      </span>
      {#if button}
        <div class="btns"><button class="btn small primary" onclick={reloadNow}><RefreshCw /> {tr("Recharger maintenant")}</button></div>
      {/if}
    </div>
  </aside>
{/if}

<style>
  .fresh {
    /* Remise à zéro du style « popover » du navigateur (centré, bordure, marge). */
    inset: auto;
    margin: 0;
    position: fixed;
    top: calc(16px + env(safe-area-inset-top));
    right: 16px;
    width: min(380px, calc(100vw - 32px));
    display: flex;
    gap: 12px;
    align-items: flex-start;
    padding: 14px 16px;
    border-radius: 16px;
    background: var(--panel-solid, var(--panel));
    color: var(--ink);
    border: 1px solid color-mix(in srgb, var(--ember) 45%, transparent);
    box-shadow: var(--shadow-2);
  }
  .fresh:not(:popover-open) {
    display: none;
  }
  .icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--ember-soft);
    color: var(--ember);
  }
  .text {
    display: grid;
    gap: 4px;
    min-width: 0;
    flex: 1;
  }
  .text span {
    color: var(--ink-2);
    font-size: 0.92rem;
    line-height: 1.35;
  }
  .btns {
    margin-top: 8px;
  }
  @media (max-width: 640px) {
    .fresh {
      top: auto;
      bottom: calc(84px + env(safe-area-inset-bottom));
      left: 12px;
      right: 12px;
      width: auto;
    }
  }
</style>
