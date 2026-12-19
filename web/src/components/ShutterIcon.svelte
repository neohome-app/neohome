<script lang="ts">
  import { onMount, untrack } from "svelte";
  import Art3D from "./Art3D.svelte";
  import { coverState, geometryOf, shapeOf } from "../lib/cover";
  import type { Device } from "../lib/types";

  /**
   * Le volet roulant dessiné à sa vraie position, à la forme de ce qu'il ferme (porte-fenêtre haute,
   * fenêtre, petite fenêtre), sur sa tuile de verre.
   *
   * Pendant qu'il bouge, le tablier suit les positions que la passerelle donne (NeoHome les relit chaque
   * seconde) : rien de calculé. Seulement si ce volet ne donne jamais sa position en route, le tablier
   * glisse vers sa destination au rythme mesuré sur ses manœuvres passées (`cover.travelS`), et se recale
   * sur la vraie position à l'arrivée. Sans mesure non plus : il reste à sa position et ondule dans son sens.
   */
  let {
    device,
    size = 52,
    tile = true,
    label = "",
    preview = null,
  }: {
    device: Device;
    size?: number;
    tile?: boolean;
    label?: string;
    /** Position à montrer tout de suite (curseur qu'on fait glisser), sans attendre le volet. */
    preview?: number | null;
  } = $props();
  // Plusieurs volets sur la même page : chaque dessin a ses propres identifiants SVG.
  const uid = $props.id();

  const dead = $derived(/dead/i.test(device.status ?? ""));
  const s = $derived(coverState(device.readings ?? {}, device.readingsAt ?? {}));
  const moving = $derived(s.moving === "opening" || s.moving === "closing");
  const real = $derived(s.position ?? 100);
  const travelS = $derived(device.cover?.travelS ?? null);
  const g = $derived(geometryOf(shapeOf(device), device.cover?.heightPct));

  // Ce mouvement-ci : d'où il est parti, et si la passerelle a déjà donné une position de passage.
  let startedAt = $state<number | null>(null);
  let liveNow = $state(false);
  let lastChange = Date.now();
  $effect(() => {
    const p = real;
    const m = moving;
    untrack(() => {
      if (m && startedAt === null) {
        startedAt = p;
        liveNow = device.cover?.live ?? false;
      } else if (!m) {
        startedAt = null;
        liveNow = false;
      } else if (p !== startedAt && p !== s.target) {
        liveNow = true;
      }
    });
  });

  /** Ouverture dessinée (0 = fermé, 100 = ouvert) et durée pour y aller. */
  let shown = $state(untrack(() => coverState(device.readings ?? {}).position ?? 100));
  let secs = $state(0.6);
  // Le dessin est d'abord peint à la position relevée ; un mouvement ne part qu'ensuite.
  let painted = $state(false);
  onMount(() => {
    const f = requestAnimationFrame(() => requestAnimationFrame(() => (painted = true)));
    return () => cancelAnimationFrame(f);
  });
  /** Glissade au rythme mesuré : seulement quand rien de réel n'arrive en route. */
  const sliding = $derived(preview === null && moving && !liveNow && travelS !== null && s.target !== null && s.target !== real);
  $effect(() => {
    if (!painted) return;
    const goal = preview !== null ? preview : sliding ? s.target! : real;
    const from = untrack(() => shown);
    if (goal === from) return;
    const now = Date.now();
    if (preview !== null) secs = 0.15;
    else if (sliding) secs = Math.min(120, (Math.abs(goal - from) * travelS!) / 100);
    // Nouvelle position réelle en route : on y va en autant de temps qu'il en a fallu pour la recevoir.
    else if (moving) secs = Math.min(2.5, Math.max(0.3, (now - lastChange) / 1000));
    else secs = 0.6;
    lastChange = now;
    shown = goal;
  });
  /** Il bouge, mais ni position de passage ni rythme mesuré : une ondulation dans son sens. */
  const bob = $derived(preview === null && moving && !liveNow && !sliding ? (s.moving === "opening" ? "up" : "down") : null);
  const tint = $derived(dead ? "offline" : real <= 5 ? "cool" : "off");
</script>

{#snippet drawing()}
  <svg class="drawn" viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <linearGradient id="{uid}-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fd3ff" /><stop offset="1" stop-color="#3f8fe0" /></linearGradient>
      <linearGradient id="{uid}-frame" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" /><stop offset="1" stop-color="#c9d3de" /></linearGradient>
      <linearGradient id="{uid}-slat" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f7fa" /><stop offset="1" stop-color="#b9c4cf" /></linearGradient>
      <pattern id="{uid}-slats" width={g.glass.w} height="4" patternUnits="userSpaceOnUse" x={g.glass.x} y={g.glass.y}><rect width={g.glass.w} height="3.2" fill="url(#{uid}-slat)" /><rect y="3.2" width={g.glass.w} height="0.8" fill="#8f9aa6" /></pattern>
      <clipPath id="{uid}-pane"><rect x={g.glass.x} y={g.glass.y} width={g.glass.w} height={g.glass.h} /></clipPath>
    </defs>
    <!-- Cadre et appui (seuil pour une porte-fenêtre) -->
    <rect x={g.frame.x} y={g.frame.y} width={g.frame.w} height={g.frame.h} rx="2.6" fill="url(#{uid}-frame)" />
    <rect x={g.sill.x} y={g.sill.y} width={g.sill.w} height={g.sill.h} rx="1.2" fill="#aab6c2" />
    <!-- Vitre, montant, traverse, poignée -->
    <rect x={g.glass.x} y={g.glass.y} width={g.glass.w} height={g.glass.h} fill="url(#{uid}-sky)" />
    {#if g.mullion}<path d="M{g.glass.x + g.glass.w / 2} {g.glass.y}v{g.glass.h}" stroke="#ffffff" stroke-opacity="0.6" stroke-width="1.6" />{/if}
    {#if g.transom}<path d="M{g.glass.x} {g.glass.y + g.glass.h / 2}h{g.glass.w}" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.6" />{/if}
    {#if g.handle}<rect x={g.glass.x + g.glass.w / 2 + 1.6} y={g.glass.y + g.glass.h * 0.52} width="1.4" height="5" rx="0.7" fill="#e9eef3" />{/if}
    <!-- Tablier -->
    <g clip-path="url(#{uid}-pane)">
      <g class="apron {bob ?? ''}" style:transform="translateY({(-g.glass.h * shown) / 100}px)" style:transition-duration="{secs}s">
        <rect x={g.glass.x} y={g.glass.y} width={g.glass.w} height={g.glass.h} fill="url(#{uid}-slats)" />
        <rect x={g.glass.x} y={g.glass.y + g.glass.h - 2.6} width={g.glass.w} height="2.6" fill="#7d8894" />
      </g>
    </g>
    <!-- Coffre -->
    <rect x={g.frame.x} y={g.frame.y} width={g.frame.w} height={g.box} rx="2.6" fill="url(#{uid}-frame)" />
    <rect x={g.frame.x + 2} y={g.frame.y + g.box - 2} width={g.frame.w - 4} height="1.4" fill="#9aa6b2" opacity="0.7" />
  </svg>
{/snippet}

{#if tile}
  <Art3D state={tint} {size} {label}>{@render drawing()}</Art3D>
{:else}
  <span class="bare" style:width="{size}px" style:height="{size}px" role={label ? "img" : undefined} aria-label={label || undefined}>{@render drawing()}</span>
{/if}

<style>
  .bare {
    display: inline-grid;
    flex: none;
  }
  .bare :global(.drawn) {
    width: 100%;
    height: 100%;
  }
  .apron {
    transform-box: view-box;
    transition-property: transform;
    transition-timing-function: linear;
  }
  .apron.down {
    animation: nh-bob-down 1.2s ease-in-out infinite;
  }
  .apron.up {
    animation: nh-bob-up 1.2s ease-in-out infinite;
  }
  @keyframes nh-bob-down {
    50% {
      translate: 0 2px;
    }
  }
  @keyframes nh-bob-up {
    50% {
      translate: 0 -2px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .apron {
      transition-duration: 0s !important;
    }
    .apron.down,
    .apron.up {
      animation: none;
    }
  }
</style>
