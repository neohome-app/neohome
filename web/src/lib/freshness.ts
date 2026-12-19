/**
 * La page affichée est-elle encore celle que le serveur sert ?
 *
 * Une page restée ouverte pendant une mise à jour garde l'ancienne interface en mémoire : anciens libellés,
 * nouveautés absentes, devant un serveur neuf. Vu deux fois en essai (« ménage
 * là-bas » toujours affiché, puis la barre de progression « pas de changement »). Le fichier d'entrée de
 * l'appli porte un nom unique à chaque fabrication : la page compare le sien à celui que le serveur annonce
 * (GET /api/ui) et se recharge quand ils diffèrent.
 *
 * Ici, seulement les décisions, sans navigateur, pour pouvoir les essayer (test/freshness.test.ts).
 */

/** Ce qui retient un rechargement : une fenêtre ouverte, une saisie en cours. */
export type Busy = "window" | "typing" | null;

export type Verdict =
  /** Rien à faire : même interface, ou impossible de comparer. */
  | "same"
  /** Interface périmée, personne n'est occupé : on recharge. */
  | "reload"
  /** Interface périmée, mais quelqu'un est occupé : on prévient, on rechargera après. */
  | "wait"
  /** Déjà rechargée pour cette version-là et toujours périmée : on ne tourne pas en rond, on le dit. */
  | "stuck";

/** Le fichier d'entrée de la page affichée, lu dans ses balises ; null en développement (pas de nom unique). */
export function ownEntry(scripts: Iterable<{ src?: string | null }>, origin: string): string | null {
  for (const s of scripts) {
    if (!s.src) continue;
    let path: string;
    try {
      const u = new URL(s.src, origin);
      if (u.origin !== origin) continue;
      path = u.pathname;
    } catch {
      continue;
    }
    if (/^\/assets\/index-[\w.-]+\.js$/.test(path)) return path;
  }
  return null;
}

export function decide(p: { own: string | null; served: string | null | undefined; busy: Busy; tried: string | null }): Verdict {
  if (!p.own || !p.served || p.own === p.served) return "same";
  if (p.tried === p.served) return "stuck";
  return p.busy ? "wait" : "reload";
}

/** Ce qui occupe la personne, d'après la page : une fenêtre ou un panneau ouvert, un champ en cours de saisie. */
export function busyOf(p: { openWindows: number; active: { tag: string; type?: string | null; editable?: boolean } | null }): Busy {
  if (p.openWindows > 0) return "window";
  const a = p.active;
  if (!a) return null;
  if (a.editable) return "typing";
  const tag = a.tag.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return "typing";
  if (tag === "INPUT") return ["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"].includes((a.type ?? "text").toLowerCase()) ? null : "typing";
  return null;
}
