/*
 * NeoHome — service worker.
 *  - garde l'appli (coquille) en cache pour qu'elle s'ouvre même quand le réseau flanche ;
 *  - /api : réseau d'abord, dernière réponse connue sinon ;
 *  - affiche les alertes reçues (Web Push) et ouvre la bonne page quand on les touche.
 * Derrière l'authentification de Caddy, tout est demandé avec les identifiants du navigateur.
 */
const SHELL = "neohome-shell-v1";
const RUNTIME = "neohome-runtime-v1";
const API = "neohome-api-v1";
const KEEP = [SHELL, RUNTIME, API];
const SHELL_FILES = ["/", "/manifest.webmanifest", "/favicon.svg", "/icons/icon-192.png", "/icons/badge-96.png"];

async function put(cacheName, url, res) {
  if (res && res.ok && res.type !== "opaque") await (await caches.open(cacheName)).put(url, res);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      for (const url of SHELL_FILES) {
        try {
          const res = await fetch(url, { credentials: "include", cache: "no-cache" });
          if (!res.ok) continue; // 401 derrière Caddy : on n'empêche pas l'installation
          if (url === "/") {
            // Les fichiers de l'interface (noms uniques à chaque version) cités par la page.
            const html = await res.clone().text();
            const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
            await Promise.all(assets.map((a) => fetch(a, { credentials: "include" }).then((r) => put(RUNTIME, a, r)).catch(() => {})));
          }
          await cache.put(url, res);
        } catch {
          /* hors ligne pendant l'installation : sera fait plus tard */
        }
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (!KEEP.includes(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Flux temps réel : jamais intercepté.
  if (url.pathname === "/api/stream" || url.pathname === "/api/events") return;

  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) await put(SHELL, "/", res.clone());
          return res; // y compris un 401 : le navigateur redemande alors le mot de passe
        } catch {
          return (await caches.match("/", { cacheName: SHELL })) || new Response("NeoHome est injoignable pour l'instant.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res.ok) await put(API, req, res.clone());
          return res;
        } catch {
          const cached = await caches.match(req, { cacheName: API });
          return cached || new Response(JSON.stringify({ error: "NeoHome ne répond pas (hors ligne)." }), { status: 503, headers: { "content-type": "application/json" } });
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    // Fichiers à nom unique : le cache suffit.
    event.respondWith(
      (async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        await put(RUNTIME, req, res.clone());
        return res;
      })(),
    );
    return;
  }

  // Le reste (icônes, manifeste) : le cache tout de suite, mis à jour en arrière-plan.
  event.respondWith(
    (async () => {
      const cached = await caches.match(req);
      const fresh = fetch(req)
        .then(async (res) => {
          await put(RUNTIME, req, res.clone());
          return res;
        })
        .catch(() => undefined);
      return cached || (await fresh) || new Response("", { status: 504 });
    })(),
  );
});

/* ---------- Alertes ---------- */

self.addEventListener("push", (event) => {
  let p = {};
  try {
    p = event.data ? event.data.json() : {};
  } catch {
    p = { body: event.data ? event.data.text() : "" };
  }
  const actions = Array.isArray(p.actions) ? p.actions.slice(0, 2) : [];
  const urls = Object.fromEntries(actions.filter((a) => a.url).map((a) => [a.action, a.url]));
  event.waitUntil(
    self.registration.showNotification(p.title || "NeoHome", {
      body: p.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag: p.tag || undefined,
      renotify: Boolean(p.tag),
      requireInteraction: p.level === "alert",
      lang: "fr",
      data: { url: p.url || "/#/alertes", urls },
      actions: actions.map((a) => ({ action: a.action, title: a.title })),
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = new URL((event.action && data.urls && data.urls[event.action]) || data.url || "/", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (win) {
        await win.focus();
        // L'appli route par ancre (#/…) : naviguer suffit, sans recharger.
        if ("navigate" in win) return win.navigate(target).catch(() => win.postMessage({ type: "open", url: target }));
        return win.postMessage({ type: "open", url: target });
      }
      return self.clients.openWindow(target);
    })(),
  );
});

/* Le navigateur a renouvelé l'abonnement : on le redonne à NeoHome. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      const opts = old ? old.options : null;
      if (!opts || !opts.applicationServerKey) return;
      const sub = event.newSubscription || (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: opts.applicationServerKey }));
      await fetch("/api/push/subscribe", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
      if (old) await fetch("/api/push/subscribe", { method: "DELETE", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: old.endpoint }) });
    })(),
  );
});
