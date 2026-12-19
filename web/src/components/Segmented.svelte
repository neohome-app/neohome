<script lang="ts" generics="T extends string">
  let { value, options, label, onchange }: { value: T; options: Array<{ value: T; label: string }>; label: string; onchange: (v: T) => void } = $props();
</script>

<div class="seg" role="group" aria-label={label}>
  {#each options as o (o.value)}
    <button type="button" aria-pressed={value === o.value} onclick={() => onchange(o.value)}>{o.label}</button>
  {/each}
</div>

<style>
  .seg {
    display: inline-flex;
    padding: 3px;
    gap: 2px;
    border-radius: 12px;
    background: var(--bg-2);
    border: 1px solid var(--line);
    max-width: 100%;
    overflow-x: auto;
  }
  button {
    border: 0;
    background: transparent;
    padding: 6px 12px;
    border-radius: 9px;
    font-weight: 700;
    font-size: 0.88rem;
    color: var(--ink-2);
    cursor: pointer;
    white-space: nowrap;
  }
  button[aria-pressed="true"] {
    background: var(--panel);
    color: var(--ink);
    box-shadow: var(--shadow-1);
  }
</style>
