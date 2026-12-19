import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PtzGlide } from "../src/wifi/ptzGlide.js";

/** Une caméra de papier : on note chaque ordre avec l'instant où il part. */
function rig(failing: string[] = []) {
  const sent: Array<[number, string]> = [];
  const fire = vi.fn(async (d: string) => {
    if (failing.includes(d)) {
      failing.splice(failing.indexOf(d), 1);
      throw new Error("injoignable");
    }
    sent.push([Date.now(), d]);
  });
  const errors: string[] = [];
  const glide = new PtzGlide({ fire, onError: (e) => errors.push(e.message) });
  return { glide, sent, fire, errors, orders: () => sent.map(([, d]) => d) };
}

describe("glissement suivi sur l'image d'une caméra", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  it("part dès que le geste dépasse le seuil, et s'arrête après le temps voulu", async () => {
    const { glide, sent } = rig();
    expect(await glide.aim(1, 40, 0)).toBe(40); // trop petit : rien ne part
    expect(sent).toEqual([]);
    expect(await glide.aim(1, 400, 0)).toBe(400);
    expect(sent).toEqual([[0, "right"]]);
    await vi.advanceTimersByTimeAsync(399);
    expect(sent.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([[0, "right"], [400, "stop"]]);
    expect(glide.moving).toBe(false);
    expect(glide.leftMs()).toBe(0);
  });

  it("le geste qui s'allonge prolonge la rotation sans renvoyer d'ordre", async () => {
    const { glide, sent } = rig();
    await glide.aim(1, 200, 0);
    await vi.advanceTimersByTimeAsync(150);
    await glide.aim(1, 500, 0);
    await vi.advanceTimersByTimeAsync(100);
    expect(await glide.aim(1, 900, 0)).toBe(650);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([[0, "right"], [900, "stop"]]);
  });

  it("revenir en arrière arrête, puis repart dans l'autre sens du trajet déjà fait en trop", async () => {
    const { glide, sent } = rig();
    await glide.aim(1, 1000, 0);
    await vi.advanceTimersByTimeAsync(600);
    await glide.aim(1, 200, 0); // elle a déjà tourné 600 : il faut revenir de 400
    expect(sent).toEqual([[0, "right"], [600, "stop"], [600, "left"]]);
    await vi.advanceTimersByTimeAsync(400);
    expect(sent.at(-1)).toEqual([1000, "stop"]);
    expect(glide.leftMs()).toBe(0);
  });

  it("deux axes : le plus grand écart d'abord, l'autre ensuite", async () => {
    const { glide, orders } = rig();
    await glide.aim(1, -300, 500);
    expect(orders()).toEqual(["up"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(orders()).toEqual(["up", "stop", "left"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(orders()).toEqual(["up", "stop", "left", "stop"]);
  });

  it("un nouveau geste repart de zéro ; dans le même sens, la caméra ne s'arrête pas entre les deux", async () => {
    const { glide, sent } = rig();
    await glide.aim(1, 1000, 0);
    await vi.advanceTimersByTimeAsync(300);
    await glide.aim(2, 400, 0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([[0, "right"], [700, "stop"]]);
    // Geste suivant dans l'autre sens : ce qui a été tourné avant ne compte plus.
    await glide.aim(3, -200, 0);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.slice(2)).toEqual([[2300, "left"], [2500, "stop"]]);
  });

  it("geste abandonné : la caméra s'arrête où elle est, sans revenir", async () => {
    const { glide, sent } = rig();
    await glide.aim(1, 0, -2000);
    await vi.advanceTimersByTimeAsync(250);
    await glide.hold();
    expect(sent).toEqual([[0, "down"], [250, "stop"]]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(sent.length).toBe(2);
  });

  it("un geste ne fait jamais tourner plus de cinq secondes par axe", async () => {
    const { glide, sent } = rig();
    expect(await glide.aim(1, 60_000, Number.NaN)).toBe(5000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual([[0, "right"], [5000, "stop"]]);
  });

  it("un autre ordre prend la main : le geste n'envoie plus rien", async () => {
    const { glide, sent } = rig();
    await glide.aim(1, 800, 0);
    glide.drop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([[0, "right"]]);
    expect(glide.moving).toBe(false);
  });

  it("caméra injoignable au départ : l'erreur revient à l'écran, et rien ne reste en attente", async () => {
    const { glide, sent } = rig(["right"]);
    await expect(glide.aim(1, 800, 0)).rejects.toThrow("injoignable");
    expect(glide.moving).toBe(false);
    expect(glide.leftMs()).toBe(0);
    // Le geste suivant marche normalement.
    await glide.aim(2, 300, 0);
    expect(sent).toEqual([[0, "right"]]);
  });

  it("un arrêt qui se perd est redonné une fois", async () => {
    const { glide, fire, orders, errors } = rig(["stop"]);
    await glide.aim(1, 200, 0);
    await vi.advanceTimersByTimeAsync(200);
    expect(orders()).toEqual(["right", "stop"]);
    expect(fire).toHaveBeenCalledTimes(3);
    expect(errors).toEqual([]);
  });
});
