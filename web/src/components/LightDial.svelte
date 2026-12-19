<script lang="ts">
  import type { Snippet } from "svelte";

  /**
   * Cadran en fer à cheval pour régler une lumière : le blanc (chaud à gauche, froid à droite)
   * ou la luminosité (`ramp="bright"`, sombre à gauche, plein feu à droite).
   * On fait glisser le repère le long de l'arc ; l'ordre part quand on relâche.
   */
  let { value, label, disabled = false, dim = false, ramp = "white", onchange, children }: { value: number | null; label: string; disabled?: boolean; dim?: boolean; ramp?: "white" | "bright"; onchange: (v: number) => void | Promise<void>; children?: Snippet<[number]> } = $props();

  const C = 130;
  const R = 94;
  const W = 48;
  const START = 135;
  const SWEEP = 270;
  const N = 60;

  let drag = $state<number | null>(null);
  // Valeur envoyée, gardée à l'écran jusqu'à ce que la lampe la confirme : sans ça, le repère
  // revient un instant à l'ancien réglage avant de repartir.
  let sent = $state<number | null>(null);
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  let svg = $state<SVGSVGElement>();
  const t = $derived(drag ?? sent ?? value ?? 0.5);
  $effect(() => {
    if (sent !== null && value !== null && Math.abs(value - sent) < 0.03) sent = null;
  });

  const at = (x: number): [number, number] => {
    const a = ((START + SWEEP * x) * Math.PI) / 180;
    return [C + R * Math.cos(a), C + R * Math.sin(a)];
  };
  const mix = (a: number[], b: number[], k: number) => a.map((v, i) => Math.round(v + (b[i]! - v) * k));
  const RAMPS = {
    white: [[246, 201, 96], [255, 253, 247], [200, 228, 252]],
    bright: [[92, 74, 46], [226, 178, 92], [255, 247, 226]],
  };
  /** Teinte de l'arc à cet endroit : ambre, blanc, bleu pâle (blanc) ou sombre, ambre, plein feu (luminosité). */
  const tint = (x: number) => {
    const [a, b, c] = RAMPS[ramp];
    return `rgb(${(x < 0.5 ? mix(a!, b!, x * 2) : mix(b!, c!, (x - 0.5) * 2)).join(" ")})`;
  };

  const segments = $derived(Array.from({ length: N }, (_, i) => {
    const [x0, y0] = at(i / N);
    const [x1, y1] = at(Math.min(1, (i + 1.15) / N));
    return { d: `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`, c: tint((i + 0.5) / N) };
  }));
  const knob = $derived(at(t));

  /** Position du doigt → valeur de 0 à 1 ; null s'il est loin de l'arc (au centre, dans l'ouverture). */
  function read(e: PointerEvent, strict: boolean): number | null {
    const box = svg!.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 2 * C - C;
    const y = ((e.clientY - box.top) / box.height) * 2 * C - C;
    if (strict && Math.abs(Math.hypot(x, y) - R) > W * 0.75) return null;
    const rel = ((Math.atan2(y, x) * 180) / Math.PI - START + 720) % 360;
    if (rel > SWEEP) return strict ? null : rel > SWEEP + (360 - SWEEP) / 2 ? 0 : 1;
    return rel / SWEEP;
  }
  async function commit(v: number) {
    sent = v;
    drag = null;
    clearTimeout(sentTimer);
    sentTimer = setTimeout(() => (sent = null), 8000);
    await onchange(v);
  }
  function down(e: PointerEvent) {
    if (disabled) return;
    const v = read(e, true);
    if (v === null) return;
    svg!.setPointerCapture(e.pointerId);
    drag = v;
  }
  function move(e: PointerEvent) {
    if (drag === null || !svg!.hasPointerCapture(e.pointerId)) return;
    drag = read(e, false) ?? drag;
  }
  function up(e: PointerEvent) {
    if (drag === null || !svg!.hasPointerCapture(e.pointerId)) return;
    svg!.releasePointerCapture(e.pointerId);
    void commit(drag);
  }

  let keyTimer: ReturnType<typeof setTimeout> | undefined;
  function key(e: KeyboardEvent) {
    if (disabled) return;
    const step = { ArrowLeft: -0.02, ArrowDown: -0.02, ArrowRight: 0.02, ArrowUp: 0.02, PageDown: -0.1, PageUp: 0.1 }[e.key];
    const next = e.key === "Home" ? 0 : e.key === "End" ? 1 : step !== undefined ? Math.min(1, Math.max(0, t + step)) : null;
    if (next === null) return;
    e.preventDefault();
    drag = next;
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => drag !== null && void commit(drag), 400);
  }
</script>

<div class="dial" class:dim class:disabled>
  <svg
    bind:this={svg}
    viewBox="0 0 {2 * C} {2 * C}"
    role="slider"
    tabindex={disabled ? -1 : 0}
    aria-label={label}
    aria-valuemin="0"
    aria-valuemax="100"
    aria-valuenow={Math.round(t * 100)}
    aria-valuetext="{Math.round(t * 100)} %"
    aria-disabled={disabled}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={() => (drag = null)}
    onkeydown={key}
  >
    <circle cx={at(0)[0]} cy={at(0)[1]} r={W / 2} fill={tint(0)} />
    <circle cx={at(1)[0]} cy={at(1)[1]} r={W / 2} fill={tint(1)} />
    {#each segments as s (s.d)}<path d={s.d} stroke={s.c} stroke-width={W} fill="none" />{/each}
    <circle class="knob" cx={knob[0]} cy={knob[1]} r={W / 2 - 4} fill={tint(t)} />
  </svg>
  <div class="center">{@render children?.(t)}</div>
</div>

<style>
  .dial {
    position: relative;
    width: min(100%, 320px);
    aspect-ratio: 1;
    margin: 0 auto;
  }
  svg {
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
    cursor: pointer;
    border-radius: 50%;
    -webkit-tap-highlight-color: transparent;
    transition:
      opacity 0.25s,
      filter 0.25s;
  }
  svg:focus-visible {
    outline: 2.5px solid var(--focus);
    outline-offset: 4px;
  }
  /* Lampe éteinte : l'arc s'assombrit comme une pièce au crépuscule, il ne devient pas gris. */
  .dim svg {
    opacity: 0.72;
    filter: saturate(0.85) brightness(0.78);
  }
  .disabled svg {
    cursor: not-allowed;
    opacity: 0.4;
  }
  .knob {
    stroke: #fff;
    stroke-width: 6;
    filter: drop-shadow(0 2px 6px rgb(0 0 0 / 35%));
  }
  .center {
    position: absolute;
    inset: 27%;
    display: grid;
    place-content: center;
    text-align: center;
    pointer-events: none;
  }
</style>
