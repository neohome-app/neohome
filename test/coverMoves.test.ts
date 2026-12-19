import { describe, expect, it } from "vitest";
import { coverMoves, coverMovesReport } from "../src/covers/moves.js";

const MIN = 60e3;
const T0 = Date.UTC(2026, 11, 10, 6, 0); // 10 déc., 7 h à Paris
const dayKey = (t: number) => new Date(t).toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });

describe("manœuvres d'un volet", () => {
  it("une descente relevée en plusieurs points compte pour une seule manœuvre", () => {
    const pts: Array<[number, number]> = [
      [T0, 100],
      [T0 + 1 * MIN, 100],
      [T0 + 2 * MIN, 60],
      [T0 + 3 * MIN, 20],
      [T0 + 4 * MIN, 0],
      [T0 + 30 * MIN, 0],
    ];
    expect(coverMoves(pts, { since: T0, dayKey })).toEqual([{ t: T0 + 2 * MIN, dir: "down", from: 100, to: 0 }]);
  });

  it("un arrêt suivi d'un demi-tour fait deux manœuvres ; une dérive de 2 % n'en fait pas", () => {
    const pts: Array<[number, number]> = [
      [T0, 0],
      [T0 + MIN, 40],
      [T0 + 2 * MIN, 30],
      [T0 + 20 * MIN, 32],
    ];
    const m = coverMoves(pts, { since: T0, dayKey });
    expect(m.map((x) => [x.dir, x.from, x.to])).toEqual([
      ["up", 0, 40],
      ["down", 40, 30],
    ]);
  });

  it("deux manœuvres dans le même sens, espacées, restent deux", () => {
    const pts: Array<[number, number]> = [
      [T0, 0],
      [T0 + MIN, 50],
      [T0 + 60 * MIN, 50],
      [T0 + 61 * MIN, 100],
    ];
    expect(coverMoves(pts, { since: T0, dayKey }).length).toBe(2);
  });

  it("le bilan compte par jour, aujourd'hui compris, et donne les dernières en premier", () => {
    const day = 24 * 60 * MIN;
    const pts: Array<[number, number]> = [
      [T0 - day, 100],
      [T0 - day + 12 * 60 * MIN, 0], // descendu la veille au soir
      [T0, 100], // monté le matin
      [T0 + 13 * 60 * MIN, 0], // redescendu le soir
    ];
    const r = coverMovesReport(pts, { since: T0 - 2 * day, now: T0 + 14 * 60 * MIN, dayKey });
    expect(r.total).toEqual({ up: 1, down: 2 });
    expect(r.today).toEqual({ up: 1, down: 1 });
    expect(r.days.at(-1)).toEqual({ day: "2026-12-10", up: 1, down: 1 });
    expect(r.days.find((d) => d.day === "2026-12-09")).toEqual({ day: "2026-12-09", up: 0, down: 1 });
    expect(r.days[0]!.day).toBe("2026-12-08");
    expect(r.recent[0]).toMatchObject({ dir: "down", t: T0 + 13 * 60 * MIN });
  });

  it("le point d'avant la fenêtre sert de départ sans compter de manœuvre avant elle", () => {
    const pts: Array<[number, number]> = [
      [T0 - 10 * MIN, 0],
      [T0 + MIN, 100],
    ];
    expect(coverMoves(pts, { since: T0, dayKey })).toEqual([{ t: T0 + MIN, dir: "up", from: 0, to: 100 }]);
  });
});
