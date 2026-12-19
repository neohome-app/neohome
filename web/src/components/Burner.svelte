<script lang="ts">
  import { Flame } from "@lucide/svelte";

  /** La seule animation non sollicitée de l'interface : la flamme, quand le brûleur tourne. */
  let { on = false, size = 28 }: { on?: boolean; size?: number } = $props();
</script>

<span class="burner" class:on style:width="{size + 16}px" style:height="{size + 16}px" aria-hidden="true">
  <Flame size={size} />
</span>

<style>
  .burner {
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--bg-2);
    color: var(--ink-3);
    flex: none;
  }
  .burner.on {
    background: var(--ember-soft);
    color: var(--ember);
  }
  .burner.on :global(svg) {
    animation: flicker 1.6s ease-in-out infinite;
    transform-origin: 50% 90%;
  }
  @keyframes flicker {
    0%,
    100% {
      transform: scale(1) rotate(0);
    }
    30% {
      transform: scale(1.07, 1.12) rotate(-3deg);
    }
    60% {
      transform: scale(0.97, 1.04) rotate(2deg);
    }
  }
</style>
