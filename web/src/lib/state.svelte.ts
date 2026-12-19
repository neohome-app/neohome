import { localize } from "./api";
import { get, post } from "./api";
import type { AuthInfo, Device, HomeData } from "./types";

export const app = $state({
  auth: null as AuthInfo | null,
  home: null as HomeData | null,
  devices: [] as Device[],
  zwave: null as unknown,
  /** Dernier état du pont Zigbee2MQTT reçu en direct. */
  zigbee: null as unknown,
  matter: null as unknown,
  /** Dernier état du Wi-Fi local (Shelly, ESPHome) reçu en direct. */
  wifi: null as unknown,
  live: false,
  error: null as string | null,
  toasts: [] as Array<{ id: number; text: string; kind: "info" | "ok" | "error" }>,
  /** Nombre de mises à jour reçues en direct (sert à rafraîchir les vues ouvertes). */
  tick: 0,
});

let toastSeq = 0;
export function toast(text: string, kind: "info" | "ok" | "error" = "info", ms = 4000) {
  const id = ++toastSeq;
  app.toasts.push({ id, text, kind });
  setTimeout(() => {
    const i = app.toasts.findIndex((t) => t.id === id);
    if (i >= 0) app.toasts.splice(i, 1);
  }, ms);
}

export async function loadHome() {
  try {
    app.home = await get<HomeData>("/api/home");
    app.error = null;
  } catch (e) {
    app.error = (e as Error).message;
  }
}

export async function loadDevices() {
  try {
    app.devices = await get<Device[]>("/api/devices");
  } catch {
    /* gardé tel quel */
  }
}

export async function loadAll() {
  // Un invité n'a que sa vue à lui (chargée par sa page) : pas d'appareils, pas d'aperçu complet.
  if (isGuest()) return;
  await Promise.all([loadHome(), loadDevices()]);
}

/* ---------- Compte connecté ---------- */
/** Portée du compte : admin, famille (member) ou invité (guest). En mode proxy : admin. */
export const scope = () => app.auth?.user?.scope ?? "admin";
export const isAdmin = () => scope() === "admin";
export const isGuest = () => scope() === "guest";
export const isTabletAccount = () => app.auth?.user?.role === "tablet";

let homeTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleHome() {
  if (homeTimer) return;
  homeTimer = setTimeout(() => {
    homeTimer = null;
    void loadHome();
  }, 1200);
}

let stream: EventSource | null = null;
// Le flux qui se rouvre après une coupure : le serveur a sans doute redémarré (mise à jour). Voir freshness.svelte.ts.
const reopenListeners = new Set<() => void>();
let dropped = false;
export function onStreamReopen(cb: () => void): () => void {
  reopenListeners.add(cb);
  return () => reopenListeners.delete(cb);
}
export function startStream() {
  if (stream || typeof EventSource === "undefined") return;
  stream = new EventSource("/api/stream");
  stream.onopen = () => {
    app.live = true;
    if (dropped) for (const cb of reopenListeners) cb();
    dropped = false;
  };
  stream.onerror = () => {
    app.live = false;
    dropped = true;
    // Coupure simple : le navigateur se rebranche tout seul. Mais s'il reçoit une réponse d'erreur (le relais
    // ou le proxy répond 502 pendant que NeoHome redémarre), il abandonne pour de bon : on rebranche nous-mêmes.
    if (stream?.readyState === EventSource.CLOSED) {
      stream = null;
      setTimeout(startStream, 5000);
    }
  };
  stream.addEventListener("reading", (ev) => {
    const r = JSON.parse((ev as MessageEvent).data) as { deviceId: string; key: string; value: unknown; time: number };
    const d = app.devices.find((x) => x.id === r.deviceId);
    if (d) {
      if (r.key === "nodeStatus") d.status = String(r.value);
      else {
        d.readings[r.key] = r.value;
        d.readingsAt[r.key] = r.time;
        d.lastSeen = Math.max(d.lastSeen ?? 0, r.time);
        const e = d.entities.find((x) => x.key === r.key);
        if (e) {
          e.value = r.value;
          e.time = r.time;
        }
      }
    }
    app.tick++;
    scheduleHome();
  });
  stream.addEventListener("zwave-admin", (ev) => {
    app.zwave = localize(JSON.parse((ev as MessageEvent).data)) as typeof app.zwave;
    app.tick++;
  });
  stream.addEventListener("zigbee", (ev) => {
    app.zigbee = localize(JSON.parse((ev as MessageEvent).data)) as typeof app.zigbee;
    app.tick++;
  });
  stream.addEventListener("matter", (ev) => {
    app.matter = localize(JSON.parse((ev as MessageEvent).data)) as typeof app.matter;
    app.tick++;
  });
  stream.addEventListener("wifi", (ev) => {
    app.wifi = localize(JSON.parse((ev as MessageEvent).data)) as typeof app.wifi;
    app.tick++;
  });
  // HomeKit : un pont relié, perdu ou retrouvé ; les écrans concernés relisent leur état.
  stream.addEventListener("homekit", () => {
    app.tick++;
  });
  stream.addEventListener("notification", (ev) => {
    const n = JSON.parse((ev as MessageEvent).data) as { title: string; message: string };
    toast(`${n.title} : ${n.message}`, "info", 8000);
    scheduleHome();
  });
}

/** À l'ouverture : demande aux vannes leurs valeurs du moment (limité côté serveur). */
export async function refreshNow() {
  try {
    await post("/api/refresh");
  } catch {
    /* sans gravité */
  }
}

export async function loadAuth() {
  app.auth = await get<AuthInfo>("/api/auth");
  return app.auth;
}

export const deviceById = (id: string) => app.devices.find((d) => d.id === id);
