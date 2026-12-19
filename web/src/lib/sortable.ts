/**
 * Ranger des cartes en les faisant glisser : à la souris tout de suite, au doigt après un appui maintenu
 * (un simple balayage continue de faire défiler la page).
 *
 * L'ordre vit dans l'état de la page : pendant le geste, `onmove` reçoit le nouvel ordre et la page se redessine ;
 * au lâcher, `ondrop` reçoit l'ordre final, à enregistrer.
 */
export interface SortOptions {
  enabled: boolean;
  /** Sélecteur des éléments rangés : enfants directs du conteneur, porteurs de `data-sort`. */
  item: string;
  /** Poignée : seule cette zone attrape l'élément (sinon tout l'élément). */
  handle?: string;
  /** Ce qui suit le doigt : par défaut l'élément entier, sinon cette partie (le titre d'un niveau…). */
  ghost?: string;
  onmove: (ids: string[]) => void;
  ondrop: (ids: string[]) => void;
}

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;

const HOLD_MS = 180;
const SLOP = 8;
const SETTLE_MS = 220;
const EDGE = 72;

/** L'élément `from` prend la place de `to` dans la liste. */
export function moved(ids: string[], from: string, to: string): string[] {
  const a = ids.indexOf(from);
  const b = ids.indexOf(to);
  if (a < 0 || b < 0 || a === b) return ids;
  const next = ids.filter((x) => x !== from);
  next.splice(b, 0, from);
  return next;
}

/**
 * Faut-il échanger ? Entre deux cartes de même taille, dès que le doigt est sur la cible : elles échangent
 * exactement leurs places. Sinon, seulement quand le doigt a dépassé le milieu de la cible dans le sens du
 * déplacement : sans cela, une petite carte et une grande se renvoient la place sans fin.
 */
export function crossed(dragged: Box, target: Box, after: boolean, x: number, y: number): boolean {
  const close = (a: number, b: number) => Math.abs(a - b) <= 0.15 * Math.max(a, b);
  if (close(dragged.width, target.width) && close(dragged.height, target.height)) return true;
  const sameRow = Math.abs(dragged.top - target.top) < Math.min(dragged.height, target.height) / 2;
  if (sameRow) return after ? x > target.left + target.width / 2 : x < target.left + target.width / 2;
  return after ? y > target.top + target.height / 2 : y < target.top + target.height / 2;
}

export function sortable(node: HTMLElement, options: SortOptions) {
  let opts = options;
  let press: { el: HTMLElement; x: number; y: number; touch: number | null } | null = null;
  let drag: { el: HTMLElement; id: string; ghost: HTMLElement; x0: number; y0: number; x: number; y: number; lock: number; first: string; last: string[] } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let frame = 0;

  const items = () => [...node.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.matches(opts.item));
  const ids = () => items().map((e) => e.dataset.sort ?? "");

  function grabbed(target: EventTarget | null): HTMLElement | null {
    if (!opts.enabled || !(target instanceof Element)) return null;
    const el = target.closest<HTMLElement>(opts.item);
    if (!el || el.parentElement !== node) return null;
    if (opts.handle) {
      const h = target.closest(opts.handle);
      if (!h || !el.contains(h) || h.closest(opts.item) !== el) return null;
    }
    return el;
  }

  function begin(el: HTMLElement, x: number, y: number) {
    const src = (opts.ghost && el.querySelector<HTMLElement>(opts.ghost)) || el;
    const r = src.getBoundingClientRect();
    const ghost = src.cloneNode(true) as HTMLElement;
    ghost.classList.add("sort-ghost");
    ghost.removeAttribute("data-sort");
    Object.assign(ghost.style, { position: "fixed", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: "0", pointerEvents: "none", zIndex: "1000" });
    document.body.appendChild(ghost);
    el.classList.add("sort-from");
    document.body.classList.add("sorting");
    const now = ids();
    drag = { el, id: el.dataset.sort ?? "", ghost, x0: x, y0: y, x, y, lock: 0, first: now.join("\n"), last: now };
    try {
      navigator.vibrate?.(8);
    } catch {
      /* pas de vibreur */
    }
    frame = requestAnimationFrame(tick);
  }

  function probe() {
    if (!drag) return;
    const { x, y, el } = drag;
    drag.ghost.style.transform = `translate(${x - drag.x0}px, ${y - drag.y0}px) scale(1.03)`;
    if (performance.now() < drag.lock) return;
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(opts.item);
    if (!hit || hit === el || hit.parentElement !== node) return;
    const list = items();
    const after = list.indexOf(hit) > list.indexOf(el);
    if (!crossed(el.getBoundingClientRect(), hit.getBoundingClientRect(), after, x, y)) return;
    const next = moved(ids(), drag.id, hit.dataset.sort ?? "");
    drag.last = next;
    drag.lock = performance.now() + SETTLE_MS;
    opts.onmove(next);
  }

  /** Près du haut ou du bas de l'écran, la page défile toute seule. */
  function tick() {
    if (!drag) return;
    const h = window.innerHeight;
    const speed = drag.y < EDGE ? -Math.ceil((EDGE - drag.y) / 5) : drag.y > h - EDGE ? Math.ceil((drag.y - (h - EDGE)) / 5) : 0;
    if (speed) {
      window.scrollBy(0, speed);
      probe();
    }
    frame = requestAnimationFrame(tick);
  }

  function end(commit: boolean) {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
    press = null;
    if (!drag) return;
    cancelAnimationFrame(frame);
    const d = drag;
    drag = null;
    d.ghost.remove();
    d.el.classList.remove("sort-from");
    document.body.classList.remove("sorting");
    // Le clic qui suit le lâcher ne doit rien ouvrir.
    const swallow = (e: Event) => (e.stopPropagation(), e.preventDefault());
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 80);
    if (commit && d.last.join("\n") !== d.first) opts.ondrop(d.last);
    else if (!commit) opts.onmove(d.first.split("\n"));
  }

  /* ----- Souris, stylet ----- */
  function pointerdown(e: PointerEvent) {
    if (e.pointerType === "touch" || e.button !== 0) return;
    const el = grabbed(e.target);
    if (!el) return;
    press = { el, x: e.clientX, y: e.clientY, touch: null };
    e.preventDefault(); // pas de sélection de texte ni de glisser natif (liens, images)
    window.addEventListener("pointermove", pointermove);
    window.addEventListener("pointerup", pointerup);
    window.addEventListener("pointercancel", pointerup);
  }
  function pointermove(e: PointerEvent) {
    if (drag) {
      drag.x = e.clientX;
      drag.y = e.clientY;
      probe();
    } else if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) {
      begin(press.el, press.x, press.y);
      pointermove(e);
    }
  }
  function pointerup(e: PointerEvent) {
    window.removeEventListener("pointermove", pointermove);
    window.removeEventListener("pointerup", pointerup);
    window.removeEventListener("pointercancel", pointerup);
    end(e.type === "pointerup");
  }

  /* ----- Doigt : appui maintenu, puis on glisse ----- */
  function touchstart(e: TouchEvent) {
    if (e.touches.length !== 1 || drag) return end(false);
    const el = grabbed(e.target);
    if (!el) return;
    const t = e.touches[0];
    if (!t) return;
    press = { el, x: t.clientX, y: t.clientY, touch: t.identifier };
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (press) begin(press.el, press.x, press.y);
    }, HOLD_MS);
  }
  function touchmove(e: TouchEvent) {
    const t = [...e.touches].find((x) => x.identifier === press?.touch);
    if (!t || !press) return;
    if (drag) {
      e.preventDefault(); // la page ne défile plus : c'est la carte qui bouge
      drag.x = t.clientX;
      drag.y = t.clientY;
      probe();
    } else if (Math.hypot(t.clientX - press.x, t.clientY - press.y) > SLOP) {
      // Le doigt est parti avant la fin de l'appui : c'était un défilement.
      if (holdTimer) clearTimeout(holdTimer);
      holdTimer = null;
      press = null;
    }
  }
  const touchend = (e: TouchEvent) => end(e.type === "touchend");
  const contextmenu = (e: Event) => {
    if (opts.enabled && grabbed(e.target)) e.preventDefault();
  };

  node.addEventListener("pointerdown", pointerdown);
  node.addEventListener("touchstart", touchstart, { passive: true });
  node.addEventListener("touchmove", touchmove, { passive: false });
  node.addEventListener("touchend", touchend);
  node.addEventListener("touchcancel", touchend);
  node.addEventListener("contextmenu", contextmenu);

  return {
    update(next: SortOptions) {
      opts = next;
      if (!next.enabled) end(false);
    },
    destroy() {
      end(false);
      node.removeEventListener("pointerdown", pointerdown);
      node.removeEventListener("touchstart", touchstart);
      node.removeEventListener("touchmove", touchmove);
      node.removeEventListener("touchend", touchend);
      node.removeEventListener("touchcancel", touchend);
      node.removeEventListener("contextmenu", contextmenu);
    },
  };
}
