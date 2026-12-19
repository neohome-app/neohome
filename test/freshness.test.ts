import { describe, expect, it } from "vitest";
import { uiEntry, uiEntryOf } from "../src/http/ui.js";
import { busyOf, decide, ownEntry } from "../web/src/lib/freshness.js";
import { isPublic } from "../src/http/policy.js";

const OLD = "/assets/index-AAAA1111.js";
const NEW = "/assets/index-BkZ3FhOU.js";
const page = (entry: string) => `<!doctype html><html><head><link rel="stylesheet" href="/assets/index-CHQ0hmsb.css"><script type="module" crossorigin src="${entry}"></script></head><body></body></html>`;

describe("interface à jour : ce que le serveur annonce", () => {
  it("lit le fichier d'entrée dans la page servie", () => {
    expect(uiEntryOf(page(NEW))).toBe(NEW);
    expect(uiEntryOf('<html><script src="/src/main.ts"></script></html>')).toBeNull();
  });

  it("relit le fichier à chaque demande : il change sous le serveur quand le paquet est remplacé", () => {
    let html = page(OLD);
    const read = () => html;
    expect(uiEntry("/web", read)).toBe(OLD);
    html = page(NEW);
    expect(uiEntry("/web", read)).toBe(NEW);
  });

  it("la question est ouverte sans connexion (le nom est déjà dans la page d'accueil), en lecture seule", () => {
    expect(isPublic("GET", "/api/ui")).toBe(true);
    expect(isPublic("POST", "/api/ui")).toBe(false);
    expect(isPublic("GET", "/api/ui/autre")).toBe(false);
  });

  it("pas d'interface, ou illisible : null, sans erreur", () => {
    expect(uiEntry(undefined)).toBeNull();
    expect(
      uiEntry("/web", () => {
        throw new Error("absent");
      }),
    ).toBeNull();
  });
});

describe("interface à jour : ce que la page décide", () => {
  it("retrouve son propre fichier d'entrée parmi ses scripts", () => {
    const origin = "https://grange.exemple.fr";
    expect(ownEntry([{ src: "https://ailleurs.example/assets/index-XXXX.js" }, { src: null }, { src: `${origin}${OLD}` }], origin)).toBe(OLD);
    expect(ownEntry([{ src: NEW }], origin)).toBe(NEW);
    // En développement : pas de nom unique, donc rien à comparer.
    expect(ownEntry([{ src: `${origin}/src/main.ts` }], origin)).toBeNull();
  });

  it("même interface, ou comparaison impossible : rien", () => {
    expect(decide({ own: NEW, served: NEW, busy: null, tried: null })).toBe("same");
    expect(decide({ own: null, served: NEW, busy: null, tried: null })).toBe("same");
    expect(decide({ own: OLD, served: null, busy: null, tried: null })).toBe("same");
    expect(decide({ own: OLD, served: undefined, busy: null, tried: null })).toBe("same");
  });

  it("interface périmée : recharge, sauf sous les doigts de quelqu'un", () => {
    expect(decide({ own: OLD, served: NEW, busy: null, tried: null })).toBe("reload");
    expect(decide({ own: OLD, served: NEW, busy: "window", tried: null })).toBe("wait");
    expect(decide({ own: OLD, served: NEW, busy: "typing", tried: null })).toBe("wait");
  });

  it("déjà rechargée pour cette version et toujours périmée : ne tourne pas en rond", () => {
    expect(decide({ own: OLD, served: NEW, busy: null, tried: NEW })).toBe("stuck");
    // Un rechargement fait pour une version d'avant n'empêche pas le suivant.
    expect(decide({ own: OLD, served: NEW, busy: null, tried: "/assets/index-ZZZZ.js" })).toBe("reload");
  });

  it("occupé : une fenêtre ouverte, ou un champ où l'on écrit ; pas un bouton ni une case", () => {
    expect(busyOf({ openWindows: 1, active: null })).toBe("window");
    expect(busyOf({ openWindows: 0, active: null })).toBeNull();
    expect(busyOf({ openWindows: 0, active: { tag: "INPUT", type: "password" } })).toBe("typing");
    expect(busyOf({ openWindows: 0, active: { tag: "input", type: null } })).toBe("typing");
    expect(busyOf({ openWindows: 0, active: { tag: "TEXTAREA" } })).toBe("typing");
    expect(busyOf({ openWindows: 0, active: { tag: "DIV", editable: true } })).toBe("typing");
    expect(busyOf({ openWindows: 0, active: { tag: "INPUT", type: "checkbox" } })).toBeNull();
    expect(busyOf({ openWindows: 0, active: { tag: "BUTTON" } })).toBeNull();
    expect(busyOf({ openWindows: 0, active: { tag: "A" } })).toBeNull();
  });
});
