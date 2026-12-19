import { busyOf, decide, ownEntry, type Busy } from "./freshness";

/**
 * Garde la page à la version que le serveur sert (voir freshness.ts pour le pourquoi et les décisions).
 *
 * On compare :
 *  - quand le flux temps réel se rouvre après une coupure : c'est le signe que le serveur a redémarré,
 *    donc le moment où une mise à jour vient de finir ;
 *  - quand on revient sur l'onglet ;
 *  - toutes les dix minutes, pour les écrans qui restent allumés (tablette au mur).
 *
 * On ne recharge jamais sous les doigts de quelqu'un : fenêtre ouverte ou champ en cours de saisie, on
 * prévient (FreshNotice) et on recharge dès que c'est fini.
 */
export const fresh = $state<{ state: "ok" | "wait" | "stuck"; busy: Busy }>({ state: "ok", busy: null });

const KEY = "neohome.interface.rechargee";
const SAY = "neohome.interface.a-dire";
const EVERY = 10 * 60 * 1000;
const POLL = 2000;

function tried(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function busy(): Busy {
  const a = document.activeElement as HTMLElement | null;
  return busyOf({
    // Les fenêtres (« dialog ») et les panneaux qui se déclarent occupés (l'assistant ouvert).
    openWindows: document.querySelectorAll("dialog[open], [data-busy]").length,
    active: a && a !== document.body ? { tag: a.tagName, type: a.getAttribute("type"), editable: a.isContentEditable } : null,
  });
}

let target: string | null = null;
let waiting: ReturnType<typeof setInterval> | null = null;
let calm = 0;

/** Recharge la page, en notant pour quelle version : si elle revient encore périmée, on ne recommence pas. */
export function reloadNow() {
  try {
    if (target) {
      sessionStorage.setItem(KEY, target);
      sessionStorage.setItem(SAY, target);
    }
  } catch {
    /* stockage indisponible : au pire un rechargement de plus */
  }
  location.reload();
}

function stopWaiting() {
  if (waiting) clearInterval(waiting);
  waiting = null;
  calm = 0;
}

/** Demande au serveur quelle interface il sert, et agit. Ne lève jamais : pendant une mise à jour, il ne répond pas. */
export async function checkFresh(): Promise<void> {
  const own = ownEntry(document.scripts, location.origin);
  if (!own) return; // en développement : pas de nom unique, rien à comparer
  let served: string | null = null;
  try {
    const res = await fetch("/api/ui", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    served = ((await res.json()) as { entry?: string | null }).entry ?? null;
  } catch {
    return;
  }
  const now = busy();
  const verdict = decide({ own, served, busy: now, tried: tried() });
  if (verdict === "same") {
    fresh.state = "ok";
    stopWaiting();
    return;
  }
  target = served;
  if (verdict === "reload") return reloadNow();
  if (verdict === "stuck") {
    fresh.state = "stuck";
    stopWaiting();
    return;
  }
  fresh.state = "wait";
  fresh.busy = now;
  if (waiting) return;
  // On attend que la personne ait fini, puis deux tours de calme (4 s) : le temps qu'un « Enregistrer »
  // cliqué juste après avoir quitté un champ soit parti.
  waiting = setInterval(() => {
    const b = busy();
    if (b) {
      fresh.busy = b;
      calm = 0;
    } else if (++calm >= 2) {
      stopWaiting();
      reloadNow();
    }
  }, POLL);
}

/**
 * À brancher une fois au démarrage de l'appli. Rend de quoi tout arrêter.
 * `onReloaded` : la page vient de se recharger d'elle-même et affiche bien la nouvelle interface ; à dire
 * à la personne, pour qu'un écran qui clignote ne reste pas sans explication.
 */
export function watchFreshness(onStreamReopen: (cb: () => void) => () => void, onReloaded: () => void = () => {}): () => void {
  try {
    const said = sessionStorage.getItem(SAY);
    if (said) {
      sessionStorage.removeItem(SAY);
      if (said === ownEntry(document.scripts, location.origin)) onReloaded();
    }
  } catch {
    /* stockage indisponible : pas de message, sans gravité */
  }
  const vis = () => document.visibilityState === "visible" && void checkFresh();
  document.addEventListener("visibilitychange", vis);
  const off = onStreamReopen(() => void checkFresh());
  const timer = setInterval(() => void checkFresh(), EVERY);
  void checkFresh();
  return () => {
    document.removeEventListener("visibilitychange", vis);
    off();
    clearInterval(timer);
    stopWaiting();
  };
}
