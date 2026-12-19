<script lang="ts">
  let { checked = false, label, disabled = false, onchange }: { checked?: boolean; label: string; disabled?: boolean; onchange?: (v: boolean) => void } = $props();
</script>

<button class="toggle" role="switch" aria-checked={checked} aria-label={label} {disabled} onclick={() => onchange?.(!checked)}>
  <span></span>
</button>

<style>
  .toggle {
    width: 46px;
    height: 28px;
    border-radius: 999px;
    border: 0;
    background: var(--line-2);
    position: relative;
    cursor: pointer;
    flex: none;
    transition: background 0.18s;
  }
  .toggle[aria-checked="true"] {
    background: var(--moss);
  }
  .toggle span {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 3px rgb(0 0 0 / 25%);
    transition: transform 0.18s;
  }
  .toggle[aria-checked="true"] span {
    transform: translateX(18px);
  }
  .toggle:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
