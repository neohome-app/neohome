<script lang="ts">
  import { app } from "../lib/state.svelte";

  /**
   * Une fenêtre (« dialog ») vit dans la couche du dessus du navigateur : un message resté dans la page
   * passait dessous, flouté par le voile de la fenêtre, donc illisible (vu en essai, en
   * branchant Dropbox). Le conteneur est donc un « popover », qui vit dans la même couche : on le remonte
   * au-dessus de tout à chaque nouveau message.
   */
  let box = $state<HTMLDivElement | null>(null);
  let seen = 0;
  $effect(() => {
    const last = app.toasts.reduce((m, t) => Math.max(m, t.id), 0);
    const count = app.toasts.length;
    if (!box || typeof box.showPopover !== "function") return; // navigateur ancien : le message reste dans la page
    try {
      const open = box.matches(":popover-open");
      if (!count) {
        if (open) box.hidePopover();
      } else if (!open) {
        box.showPopover();
      } else if (last > seen) {
        // Un message de plus : on repasse devant une fenêtre ouverte entre-temps.
        box.hidePopover();
        box.showPopover();
      }
    } catch {
      /* sans gravité : le message reste dans la page */
    }
    seen = Math.max(seen, last);
  });
</script>

<div class="toasts" popover="manual" bind:this={box} role="status" aria-live="polite">
  {#each app.toasts as t (t.id)}
    <div class="toast {t.kind}">{t.text}</div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    z-index: 100;
    left: 50%;
    transform: translateX(-50%);
    bottom: calc(84px + env(safe-area-inset-bottom));
    display: grid;
    gap: 8px;
    width: min(460px, calc(100vw - 32px));
    pointer-events: none;
    /* Remise à zéro de l'habillage d'un « popover » (cadre, fond, centrage) : seuls les messages se voient. */
    top: auto;
    right: auto;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    overflow: visible;
  }
  .toast {
    background: var(--ink);
    color: var(--bg);
    padding: 12px 16px;
    border-radius: 14px;
    box-shadow: var(--shadow-2);
    font-weight: 700;
    animation: in 0.25s ease;
  }
  .toast.error {
    background: var(--alert);
    color: #fff;
  }
  .toast.ok {
    background: var(--moss);
    color: #fff;
  }
  @keyframes in {
    from {
      transform: translateY(10px);
      opacity: 0;
    }
  }
  @media (min-width: 900px) {
    .toasts {
      bottom: 24px;
    }
  }
</style>
