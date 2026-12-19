<script lang="ts">
  import { tr } from "../lib/i18n";
  import { X } from "@lucide/svelte";
  import type { Snippet } from "svelte";

  let { open = $bindable(false), title, wide = false, children, footer }: { open?: boolean; title: string; wide?: boolean; children: Snippet; footer?: Snippet } = $props();
  let dlg: HTMLDialogElement;

  /**
   * Cliquer à côté de la fenêtre la ferme, mais seulement si le geste a commencé ET fini à côté.
   * Sélectionner un texte dans un champ en laissant la souris sortir de la fenêtre donne aussi un « clic »
   * sur le fond (appui dedans, relâchement dehors) : la fenêtre se fermait, et la saisie avec
   * (vu en essai). Même chose à l'envers : appui dehors, relâchement dedans.
   */
  let pressedOutside = false;
  let releasedOutside = false;
  function onPress(e: PointerEvent) {
    pressedOutside = e.target === dlg;
    releasedOutside = false;
  }
  function onRelease(e: PointerEvent) {
    releasedOutside = e.target === dlg;
  }
  function onClick(e: MouseEvent) {
    const outside = e.target === dlg && pressedOutside && releasedOutside;
    pressedOutside = releasedOutside = false;
    if (outside) open = false;
  }

  $effect(() => {
    if (open && !dlg.open) dlg.showModal();
    else if (!open && dlg.open) dlg.close();
  });
</script>

<dialog bind:this={dlg} class:wide onclose={() => (open = false)} onpointerdown={onPress} onpointerup={onRelease} onclick={onClick} aria-label={title}>
  <header>
    <h2>{title}</h2>
    <button class="btn ghost small" onclick={() => (open = false)} aria-label={tr("Fermer")}><X /></button>
  </header>
  <div class="body">{@render children()}</div>
  {#if footer}<footer>{@render footer()}</footer>{/if}
</dialog>

<style>
  dialog {
    border: 1px solid var(--line);
    border-radius: var(--r-l);
    padding: 0;
    width: min(560px, calc(100vw - 24px));
    max-height: min(88vh, 900px);
    background: var(--panel);
    color: var(--ink);
    box-shadow: var(--shadow-2);
    display: flex;
    flex-direction: column;
  }
  dialog:not([open]) {
    display: none;
  }
  dialog.wide {
    width: min(860px, calc(100vw - 24px));
  }
  dialog::backdrop {
    background: rgb(15 21 29 / 45%);
    backdrop-filter: blur(3px);
  }
  dialog[open] {
    animation: rise 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  @keyframes rise {
    from {
      transform: translateY(16px);
      opacity: 0;
    }
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 18px 8px 20px;
  }
  .body {
    padding: 8px 20px 20px;
    overflow: auto;
  }
  footer {
    display: flex;
    gap: 10px;
    justify-content: flex-end;
    padding: 12px 20px 18px;
    border-top: 1px solid var(--line);
    flex-wrap: wrap;
  }
  @media (max-width: 640px) {
    dialog {
      margin: auto 0 0;
      width: 100vw;
      max-width: 100vw;
      border-radius: var(--r-l) var(--r-l) 0 0;
      max-height: 92vh;
      padding-bottom: env(safe-area-inset-bottom);
    }
  }
</style>
