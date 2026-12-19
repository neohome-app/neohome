<script lang="ts">
  import type { Snippet } from "svelte";
  import type { ArtState } from "../lib/art";

  /**
   * Un objet 3D de la charte sur sa tuile de verre. La teinte de la tuile dit l'état
   * (voir lib/art.ts) ; `bare` montre l'objet seul, sans tuile (grandes cartes, en-têtes).
   */
  let { src = "", state = "off", size = 56, bare = false, label = "", children }: { src?: string; state?: ArtState; size?: number; bare?: boolean; label?: string; children?: Snippet } = $props();
</script>

<span class="art {state}" class:bare style:--s="{size}px" role={label ? "img" : undefined} aria-label={label || undefined} aria-hidden={label ? undefined : "true"}>
  {#if children}{@render children()}{:else}<img {src} alt="" loading="lazy" decoding="async" draggable="false" />{/if}
</span>

<style>
  .art {
    --tile: var(--s);
    flex: none;
    width: var(--tile);
    height: var(--tile);
    border-radius: calc(var(--tile) * 0.28);
    display: grid;
    place-items: center;
    background: var(--art-bg);
    border: 1px solid var(--art-line);
    box-shadow: var(--art-shadow);
    transition:
      background 0.25s ease,
      box-shadow 0.25s ease,
      border-color 0.25s ease;
  }
  .art :global(.drawn) {
    width: 82%;
    height: 82%;
    filter: drop-shadow(0 4px 6px rgb(0 0 0 / 30%));
  }
  .art img {
    width: 78%;
    height: 78%;
    object-fit: contain;
    filter: drop-shadow(0 4px 6px rgb(0 0 0 / 30%));
    user-select: none;
    pointer-events: none;
  }
  .art.on {
    background: linear-gradient(160deg, rgb(255 196 110 / 55%), rgb(255 150 60 / 18%));
    border-color: rgb(255 205 130 / 70%);
    box-shadow:
      inset 0 1px 0 rgb(255 235 190 / 65%),
      0 0 22px rgb(255 170 80 / 35%);
  }
  .art.heat {
    background: linear-gradient(160deg, rgb(255 120 60 / 55%), rgb(255 80 40 / 18%));
    border-color: rgb(255 140 90 / 70%);
    box-shadow:
      inset 0 1px 0 rgb(255 200 170 / 60%),
      0 0 22px rgb(255 100 50 / 35%);
  }
  .art.cool {
    background: linear-gradient(160deg, rgb(80 170 255 / 50%), rgb(60 120 255 / 16%));
    border-color: rgb(130 200 255 / 65%);
    box-shadow:
      inset 0 1px 0 rgb(200 235 255 / 60%),
      0 0 22px rgb(80 170 255 / 30%);
  }
  .art.alert {
    background: linear-gradient(160deg, rgb(255 80 70 / 55%), rgb(255 50 40 / 18%));
    border-color: rgb(255 120 110 / 75%);
    box-shadow:
      inset 0 1px 0 rgb(255 190 180 / 60%),
      0 0 24px rgb(255 69 58 / 40%);
  }
  .art.offline {
    background: rgb(127 127 127 / 8%);
    border-style: dashed;
    box-shadow: none;
  }
  .art.offline img {
    opacity: 0.45;
    filter: grayscale(1);
  }
  .art.bare {
    background: none;
    border: 0;
    box-shadow: none;
  }
  .art.bare img {
    width: 100%;
    height: 100%;
  }
</style>
