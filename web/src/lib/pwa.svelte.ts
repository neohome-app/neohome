import { tr } from "./i18n";
import { api, get, post } from "./api";

/** Appli installable (PWA) et alertes sur le téléphone (Web Push). */

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

export const pwa = $state({
  /** Le navigateur propose l'installation (Chrome, Edge, Android). */
  canInstall: false,
  installed: false,
});

let deferred: InstallPrompt | null = null;

export const isStandalone = () =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const isIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** Démarrage : enregistre le service worker et écoute la proposition d'installation. */
export function registerPwa() {
  pwa.installed = isStandalone();
  addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPrompt;
    pwa.canInstall = true;
  });
  addEventListener("appinstalled", () => {
    pwa.installed = true;
    pwa.canInstall = false;
    deferred = null;
  });
  if (!("serviceWorker" in navigator) || !isSecureContext) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
    /* sans service worker, l'appli marche comme un site normal */
  });
  // Notification touchée alors que l'appli était déjà ouverte.
  navigator.serviceWorker.addEventListener("message", (e) => {
    const d = e.data as { type?: string; url?: string } | null;
    if (d?.type === "open" && d.url) {
      const u = new URL(d.url, location.origin);
      if (u.origin === location.origin) location.hash = u.hash || "#/";
    }
  });
}

export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  await deferred.prompt();
  const { outcome } = await deferred.userChoice;
  deferred = null;
  pwa.canInstall = false;
  return outcome === "accepted";
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return reg ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
}

/** Abonnement de ce téléphone, s'il existe. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** Abonne ce téléphone aux alertes. Lance une erreur lisible si c'est impossible. */
export async function subscribePush(): Promise<PushSubscription> {
  if (!pushSupported()) {
    throw new Error(isIOS() && !isStandalone() ? tr("Sur iPhone, ajoute d'abord NeoHome à l'écran d'accueil, puis ouvre-le depuis son icône.") : tr("Ce navigateur ne sait pas recevoir d'alertes."));
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(tr("Les notifications sont refusées. Autorise-les dans les réglages du téléphone pour NeoHome."));
  const { publicKey } = await get<{ publicKey: string }>("/api/push/key");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Abonnement fait avec d'autres clés (réinstallation de NeoHome) : on le refait.
  const current = sub?.options.applicationServerKey;
  if (sub && current && btoa(String.fromCharCode(...new Uint8Array(current))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") !== publicKey) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  await post("/api/push/subscribe", sub.toJSON());
  return sub;
}

export async function unsubscribePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await api("DELETE", "/api/push/subscribe", { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

export async function testPush(): Promise<{ sent: number; failed: number }> {
  const sub = await currentSubscription();
  return post("/api/push/test", sub ? { endpoint: sub.endpoint } : {});
}
