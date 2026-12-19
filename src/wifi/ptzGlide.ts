import type { PtzDirection } from "./tuyaCamera.js";

/**
 * Glissement suivi sur l'image d'une caméra : la caméra tourne PENDANT que le doigt glisse, pas après.
 *
 * L'écran envoie, tout au long du geste, la distance totale glissée depuis son début, traduite ici en durée de
 * rotation par axe (`aim`). La caméra ne sait que « partir dans une direction » et « s'arrêter » : on la fait
 * partir dès que le geste dépasse le seuil, on la laisse tourner tant que la cible s'éloigne (sans lui renvoyer
 * d'ordre), et on l'arrête quand elle a tourné ce qu'il fallait. Un axe à la fois, le plus grand écart d'abord.
 *
 * Les durées sont signées : positif = à droite (pan), en haut (tilt).
 */

type Axis = "pan" | "tilt";
const DIRECTION: Record<Axis, [PtzDirection, PtzDirection]> = { pan: ["right", "left"], tilt: ["up", "down"] };

export interface PtzGlideOptions {
  fire: (direction: PtzDirection | "stop") => Promise<void>;
  now?: () => number;
  /** En dessous, la caméra ne réagit pas de façon fiable : on attend que le geste grandisse. */
  minMs?: number;
  /** Un geste ne fait jamais tourner plus longtemps que ça par axe. */
  maxMs?: number;
  /** Un ordre parti tout seul (arrêt à l'heure, axe suivant) n'a pas pu partir : caméra injoignable. */
  onError?: (e: Error) => void;
}

export class PtzGlide {
  private target: Record<Axis, number> = { pan: 0, tilt: 0 };
  /** Ce que les rotations terminées ont déjà parcouru. */
  private done: Record<Axis, number> = { pan: 0, tilt: 0 };
  private run: { axis: Axis; sign: 1 | -1; since: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private gesture: number | string | null = null;
  private readonly now: () => number;
  private readonly minMs: number;
  private readonly maxMs: number;

  constructor(private readonly opts: PtzGlideOptions) {
    this.now = opts.now ?? Date.now;
    this.minMs = opts.minMs ?? 80;
    this.maxMs = opts.maxMs ?? 5_000;
  }

  /** Rotation parcourue sur un axe à cet instant (celle en cours comprise). */
  private reached(axis: Axis): number {
    const r = this.run;
    return this.done[axis] + (r && r.axis === axis ? r.sign * (this.now() - r.since) : 0);
  }

  /** Temps de rotation qu'il reste à faire, les deux axes ensemble. */
  leftMs(): number {
    return Math.abs(this.target.pan - this.reached("pan")) + Math.abs(this.target.tilt - this.reached("tilt"));
  }

  get moving(): boolean {
    return this.run !== null;
  }

  /**
   * Nouvelle cible du geste `gesture` : durées de rotation voulues depuis le début de ce geste.
   * Un autre geste repart de zéro (la rotation du précédent s'arrête là où elle en est).
   * Rend le temps de rotation restant, une fois le premier ordre parti.
   */
  async aim(gesture: number | string, panMs: number, tiltMs: number): Promise<number> {
    if (gesture !== this.gesture) {
      this.gesture = gesture;
      this.done = { pan: 0, tilt: 0 };
      if (this.run) this.run.since = this.now();
    }
    const lim = (v: number) => Math.max(-this.maxMs, Math.min(this.maxMs, Number.isFinite(v) ? v : 0));
    this.target = { pan: lim(panMs), tilt: lim(tiltMs) };
    await this.kick();
    return this.leftMs();
  }

  /** Le geste s'arrête là : la caméra ne va pas plus loin que ce qu'elle a déjà tourné. */
  async hold(): Promise<void> {
    this.target = { pan: this.reached("pan"), tilt: this.reached("tilt") };
    await this.kick();
  }

  /** Un autre ordre (flèche, arrêt, autre écran) a pris la main : on oublie le geste, sans rien envoyer. */
  drop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.run = null;
    this.gesture = null;
    this.target = { pan: 0, tilt: 0 };
    this.done = { pan: 0, tilt: 0 };
  }

  /** Les ordres partent un par un, dans l'ordre. L'échec revient à celui qui a demandé, sans bloquer la suite. */
  private kick(): Promise<void> {
    const p = this.chain.then(() => this.step());
    this.chain = p.catch(() => {});
    return p;
  }

  private async step(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (;;) {
      const r = this.run;
      if (r) {
        const ran = this.now() - r.since;
        const left = (this.target[r.axis] - this.done[r.axis]) * r.sign - ran;
        if (left > 0) {
          // Elle tourne déjà dans le bon sens : on la laisse faire, et on revient l'arrêter à temps.
          this.timer = setTimeout(() => void this.kick().catch((e: Error) => this.opts.onError?.(e)), left);
          this.timer.unref?.();
          return;
        }
        this.run = null;
        this.done[r.axis] += r.sign * ran;
        // Un arrêt perdu laisserait la caméra tourner jusqu'en butée : on le redonne une fois.
        await this.opts.fire("stop").catch(() => this.opts.fire("stop"));
        continue;
      }
      const rest = (a: Axis) => this.target[a] - this.done[a];
      const axis: Axis = Math.abs(rest("pan")) >= Math.abs(rest("tilt")) ? "pan" : "tilt";
      if (Math.abs(rest(axis)) < this.minMs) return;
      const sign = rest(axis) > 0 ? 1 : -1;
      // Le chrono part à l'envoi de l'ordre, comme il s'arrêtera à l'envoi de l'arrêt : les délais du réseau se compensent.
      this.run = { axis, sign, since: this.now() };
      try {
        await this.opts.fire(DIRECTION[axis][sign > 0 ? 0 : 1]);
      } catch (e) {
        // L'ordre n'est pas parti : la caméra n'a pas bougé, on n'insiste pas.
        this.run = null;
        this.target = { ...this.done };
        throw e;
      }
    }
  }
}
