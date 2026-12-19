<script lang="ts">
  import { tr } from "../lib/i18n";
  // Explication rangée derrière un « ⓘ » : elle n'apparaît que si on la demande.
  import type { Snippet } from "svelte";
  import { Info as InfoIcon } from "@lucide/svelte";

  let { text, children, label = tr("Explication") }: { text?: string; children?: Snippet; label?: string } = $props();
  let open = $state(false);
  let root: HTMLSpanElement | undefined = $state();

  function outside(e: MouseEvent) {
    if (open && root && !root.contains(e.target as Node)) open = false;
  }
  function key(e: KeyboardEvent) {
    if (e.key === "Escape") open = false;
  }
</script>

<svelte:window onclick={outside} onkeydown={key} />

<span class="info" bind:this={root}>
  <button type="button" class="info-btn" aria-label={label} aria-expanded={open} onclick={() => (open = !open)}><InfoIcon size={16} /></button>
  {#if open}
    <span class="info-pop" role="note">{#if children}{@render children()}{:else}{text}{/if}</span>
  {/if}
</span>

<style>
  .info {
    position: relative;
    display: inline-flex;
    vertical-align: middle;
  }
  .info-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--ink-3, #6f7b8a);
    cursor: pointer;
  }
  .info-btn:hover,
  .info-btn[aria-expanded="true"] {
    color: var(--ink, #eef2f6);
    background: var(--panel-2, #1d2733);
  }
  .info-pop {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 30;
    width: max-content;
    max-width: min(300px, 78vw);
    padding: 12px 14px;
    border: 1px solid var(--line-2, #324152);
    border-radius: 12px;
    background: var(--panel-2, #1d2733);
    color: var(--ink, #eef2f6);
    font-size: 0.875rem;
    font-weight: 400;
    line-height: 1.45;
    text-align: left;
    white-space: normal;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  }
</style>
