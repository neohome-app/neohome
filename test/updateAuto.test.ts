import { describe, expect, it } from "vitest";
import type { UpdateCheck, UpdateStatus } from "../src/update.js";
import { ANNOUNCE_EVERY_MS, AUTO_UPDATE_HOUR, AutoUpdate, updateMode } from "../src/updateAuto.js";

const V_OLD = "0.1.0+202612161033.5516b88";
const V_NEW = "0.1.0+202612161623.f869229";

/** 17/12/2026 à l'heure donnée, heure de Paris (UTC+1 en décembre). */
const at = (hour: number, min = 5, day = 17) => Date.UTC(2026, 11, day, hour - 1, min);

function make(opts: { mode?: string; canApply?: boolean; check?: Partial<UpdateCheck>; status?: UpdateStatus; now?: number } = {}) {
  const settings = new Map<string, unknown>(opts.mode ? [["update.mode", opts.mode]] : []);
  const state = { now: opts.now ?? at(AUTO_UPDATE_HOUR), status: opts.status ?? ({ phase: "idle" } as UpdateStatus), checks: 0 };
  const requests: Array<string | null> = [];
  const notes: Array<{ title: string; message: string; level: string }> = [];
  const audits: string[] = [];
  const check: UpdateCheck = { current: V_OLD, channel: "stable", arch: "arm64", latest: V_NEW, updateAvailable: true, ...opts.check };
  const auto = new AutoUpdate({
    getSetting: (k) => settings.get(k),
    setSetting: (k, v) => void settings.set(k, v),
    now: () => state.now,
    tz: () => "Europe/Paris",
    check: async () => (state.checks++, check),
    status: () => state.status,
    canApply: () => opts.canApply ?? true,
    request: (to) => void requests.push(to),
    notify: (n) => void notes.push(n),
    audit: (what, detail) => void audits.push(`${what} : ${detail}`),
  });
  return { auto, settings, state, requests, notes, audits };
}

describe("mises à jour automatiques : le réglage", () => {
  it("manuel par défaut : tant que personne ne l'a demandé, rien ne s'installe tout seul", async () => {
    const { auto, requests, state } = make();
    expect(auto.mode()).toBe("manual");
    expect(await auto.tick()).toBe("off");
    expect(requests).toEqual([]);
    expect(state.checks).toBe(0); // pas même une lecture du dépôt
  });
  it("une valeur inconnue vaut « manuel »", () => {
    expect(updateMode("n'importe quoi")).toBe("manual");
    expect(updateMode(undefined)).toBe("manual");
    expect(updateMode("auto")).toBe("auto");
  });
  it("le choix est gardé", () => {
    const { auto, settings } = make();
    auto.setMode("auto");
    expect(settings.get("update.mode")).toBe("auto");
    expect(auto.mode()).toBe("auto");
  });
});

describe("mises à jour automatiques : la nuit", () => {
  it("à 4 h, une version plus récente : la demande est déposée, comme par le bouton", async () => {
    const { auto, requests, audits } = make({ mode: "auto" });
    expect(await auto.tick()).toBe("started");
    expect(requests).toEqual([V_NEW]);
    expect(audits).toEqual([`Mise à jour automatique lancée : ${V_OLD} → ${V_NEW}`]);
  });
  it("en dehors de 4 h (heure de la maison), on ne regarde même pas", async () => {
    for (const hour of [0, 3, 5, 12, 23]) {
      const { auto, requests, state } = make({ mode: "auto", now: at(hour) });
      expect(await auto.tick()).toBe("wait");
      expect(requests).toEqual([]);
      expect(state.checks).toBe(0);
    }
  });
  it("une seule tentative par nuit, même si on repasse toutes les 10 minutes", async () => {
    const { auto, requests, state } = make({ mode: "auto" });
    expect(await auto.tick()).toBe("started");
    state.now = at(AUTO_UPDATE_HOUR, 15);
    expect(await auto.tick()).toBe("already");
    state.now = at(AUTO_UPDATE_HOUR, 55);
    expect(await auto.tick()).toBe("already");
    expect(requests).toHaveLength(1);
  });
  it("la nuit suivante, on regarde de nouveau", async () => {
    const { auto, requests, state } = make({ mode: "auto" });
    await auto.tick();
    state.now = at(AUTO_UPDATE_HOUR, 5, 18);
    expect(await auto.tick()).toBe("started");
    expect(requests).toHaveLength(2);
  });
  it("déjà à jour : rien, et on ne relit pas le dépôt de la nuit", async () => {
    const { auto, requests, state } = make({ mode: "auto", check: { latest: V_OLD, updateAvailable: false } });
    expect(await auto.tick()).toBe("none");
    state.now = at(AUTO_UPDATE_HOUR, 25);
    expect(await auto.tick()).toBe("already");
    expect(requests).toEqual([]);
    expect(state.checks).toBe(1);
  });
  it("dépôt injoignable : pas une tentative, on réessaie dix minutes plus tard", async () => {
    const { auto, requests, state } = make({ mode: "auto", check: { latest: null, updateAvailable: false, error: "dépôt injoignable (HTTP 503)" } });
    expect(await auto.tick()).toBe("wait");
    state.now = at(AUTO_UPDATE_HOUR, 15);
    expect(await auto.tick()).toBe("wait");
    expect(state.checks).toBe(2);
    expect(requests).toEqual([]);
  });
  it("le service système n'est pas activé (pas de « neohome-setup --maj ») : aucune demande dans le vide", async () => {
    const { auto, requests, state } = make({ mode: "auto", canApply: false });
    expect(await auto.tick()).toBe("inactive");
    expect(requests).toEqual([]);
    expect(state.checks).toBe(0);
  });
  it("une mise à jour est déjà en cours (bouton) : on ne dépose rien par-dessus", async () => {
    const { auto, requests } = make({ mode: "auto", status: { phase: "updating", at: at(AUTO_UPDATE_HOUR) } });
    expect(await auto.tick()).toBe("wait");
    expect(requests).toEqual([]);
  });
  it("une version qui n'a pas démarré n'est pas retentée chaque nuit", async () => {
    const { auto, requests, state } = make({ mode: "auto", status: { phase: "rolledback", from: V_OLD, to: V_NEW, at: at(AUTO_UPDATE_HOUR, 5, 16) } });
    expect(await auto.tick()).toBe("skipped");
    state.now = at(AUTO_UPDATE_HOUR, 5, 18);
    expect(await auto.tick()).toBe("skipped");
    expect(requests).toEqual([]);
  });
  it("mais la version suivante, elle, est essayée", async () => {
    const { auto, requests } = make({ mode: "auto", status: { phase: "rolledback", from: V_OLD, to: "0.1.0+202612161200.aaaaaaa", at: at(AUTO_UPDATE_HOUR, 5, 16) } });
    expect(await auto.tick()).toBe("started");
    expect(requests).toEqual([V_NEW]);
  });
});

describe("mises à jour automatiques : dire ce qui s'est passé", () => {
  it("réussie : une notification, une seule, au redémarrage", async () => {
    const { auto, notes, state } = make({ mode: "auto" });
    await auto.tick();
    expect(notes).toEqual([]); // rien tant que le service n'a pas fini
    state.status = { phase: "ok", from: V_OLD, to: V_NEW, at: state.now + 40_000 };
    state.now += 60_000;
    auto.report();
    auto.report();
    await auto.tick();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ level: "info", title: "NeoHome s'est mis à jour" });
    expect(notes[0]!.message).toContain("f869229");
  });
  it("le nouveau NeoHome n'a pas démarré : alerte, version précédente rétablie", async () => {
    const { auto, notes, state } = make({ mode: "auto" });
    await auto.tick();
    state.status = { phase: "rolledback", from: V_OLD, to: V_NEW, at: state.now + 200_000 };
    auto.report();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ level: "alert", title: "Mise à jour automatique annulée" });
  });
  it("échec complet : alerte avec le message du service", async () => {
    const { auto, notes, state } = make({ mode: "auto" });
    await auto.tick();
    state.status = { phase: "failed", from: V_OLD, message: "la lecture du dépôt a échoué", at: state.now + 5_000 };
    auto.report();
    expect(notes[0]).toMatchObject({ level: "alert", message: "la lecture du dépôt a échoué" });
  });
  it("un vieil état (mise à jour par le bouton, la veille) ne déclenche pas de notification", async () => {
    const { auto, notes, state } = make({ mode: "auto", status: { phase: "ok", from: "x", to: V_OLD, at: at(11, 56, 16) } });
    await auto.tick();
    auto.report();
    expect(notes).toEqual([]);
    expect(state.status.phase).toBe("ok");
  });
  it("une mise à jour faite par le bouton ne se signale pas (la personne est devant l'écran)", () => {
    const { auto, notes } = make({ mode: "manual", status: { phase: "ok", from: V_OLD, to: V_NEW, at: at(12) } });
    auto.report();
    expect(notes).toEqual([]);
  });
});

describe("mises à jour à la main : prévenir qu'il y a du neuf", () => {
  it("une version plus récente : une notification, avec le chemin jusqu'au bouton", async () => {
    const { auto, notes, requests } = make({ now: at(10) });
    expect(await auto.announce()).toBe("told");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ level: "info", title: "Mise à jour de NeoHome disponible" });
    expect(notes[0]!.message).toContain("f869229");
    expect(notes[0]!.message).toContain("Réglages → Système → Mettre à jour");
    expect(requests).toEqual([]); // prévenir, pas installer
  });
  it("une seule fois par version, même des jours durant", async () => {
    const { auto, notes, state } = make({ now: at(10) });
    await auto.announce();
    state.now = at(17);
    expect(await auto.announce()).toBe("already");
    state.now = at(10, 5, 18);
    expect(await auto.announce()).toBe("already");
    state.now = at(10, 5, 25);
    expect(await auto.announce()).toBe("already");
    expect(notes).toHaveLength(1);
  });
  it("le dépôt n'est relu que toutes les six heures, pas à chaque passage", async () => {
    const { auto, state } = make({ now: at(9), check: { latest: V_OLD, updateAvailable: false } });
    expect(await auto.announce()).toBe("none");
    for (const min of [15, 25, 35, 45, 55]) {
      state.now = at(9, min);
      expect(await auto.announce()).toBe("wait");
    }
    expect(state.checks).toBe(1);
    state.now = at(9) + ANNOUNCE_EVERY_MS + 1;
    expect(await auto.announce()).toBe("none");
    expect(state.checks).toBe(2);
  });
  it("jamais la nuit : pas de notification à 3 h du matin pour une mise à jour", async () => {
    for (const hour of [0, 3, 4, 7, 21, 23]) {
      const { auto, notes, state } = make({ now: at(hour) });
      expect(await auto.announce()).toBe("wait");
      expect(notes).toEqual([]);
      expect(state.checks).toBe(0);
    }
  });
  it("déjà à jour : rien", async () => {
    const { auto, notes } = make({ now: at(10), check: { latest: V_OLD, updateAvailable: false } });
    expect(await auto.announce()).toBe("none");
    expect(notes).toEqual([]);
  });
  it("dépôt injoignable : rien, et on réessaie dans l'heure plutôt que dans six", async () => {
    const { auto, notes, state } = make({ now: at(10), check: { latest: null, updateAvailable: false, error: "dépôt injoignable (HTTP 503)" } });
    expect(await auto.announce()).toBe("none");
    state.now = at(10, 35);
    expect(await auto.announce()).toBe("wait");
    state.now = at(11, 6);
    expect(await auto.announce()).toBe("none");
    expect(state.checks).toBe(2);
    expect(notes).toEqual([]);
  });
  it("la version suivante s'annonce à son tour", async () => {
    const { auto, notes, settings } = make({ now: at(10) });
    settings.set("update.announced", "0.1.0+202612161200.aaaaaaa");
    expect(await auto.announce()).toBe("told");
    expect(notes).toHaveLength(1);
  });
  it("bouton pas encore activé sur la machine : la notification donne la commande à taper", async () => {
    const { auto, notes } = make({ now: at(10), canApply: false });
    await auto.announce();
    expect(notes[0]!.message).toContain("sudo apt update && sudo apt install --only-upgrade neohome");
  });
  it("mode automatique : aucune annonce, l'installation de la nuit dira elle-même ce qu'elle a fait", async () => {
    const { auto, notes, state } = make({ mode: "auto", now: at(10) });
    expect(await auto.announce()).toBe("auto");
    expect(await auto.tick()).toBe("wait");
    expect(notes).toEqual([]);
    expect(state.checks).toBe(0);
  });
  it("le passage régulier (toutes les 10 minutes) fait l'annonce tout seul en mode manuel", async () => {
    const { auto, notes } = make({ now: at(10) });
    expect(await auto.tick()).toBe("off");
    expect(notes).toHaveLength(1);
  });
  it("pendant une mise à jour en cours, on n'annonce rien", async () => {
    const { auto, notes } = make({ now: at(10), status: { phase: "updating", at: at(10) } });
    expect(await auto.announce()).toBe("wait");
    expect(notes).toEqual([]);
  });
});
