import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { FORGOT_HOURS, INVITE_HOURS, JOIN_HOURS, publicPrincipal, roleLabel, type Auth, type Principal, type UserView } from "../auth.js";
import { invitationMail, type Mailer } from "../mail.js";
import { authorize, isPublic } from "./policy.js";

/**
 * Comptes : connexion, invitations, tablettes, profil, envoi des e-mails,
 * et le contrôle d'accès appliqué à toute l'API (/api/…).
 */

export interface AccountsContext {
  auth: Auth;
  mailer?: Mailer;
  site: () => { name: string; publicUrl?: string };
  /** PUBLIC_URL de l'environnement (le réglage de NeoHome passe devant). */
  publicUrl?: string;
  /** Adresse de la maison par le relais d'accès à distance, quand il est allumé et connecté. */
  remoteAddress?: () => string | null;
  setupDone: () => boolean;
  /** Les autres maisons NeoHome de chaque compte (pour passer de l'une à l'autre). */
  houses?: { get(userId: string): SavedHouse[]; set(userId: string, list: SavedHouse[]): void };
  /** Thème et couleur d'accentuation choisis par chaque compte (les noms sont ceux des applis). */
  appearance?: { get(userId: string): Appearance; set(userId: string, value: Appearance): void };
  /** Mot de passe oublié sans envoi d'e-mails réglé : l'e-mail part par le service de Neovation (adresse confirmée seulement). */
  motDePasse?: (o: { to: string; lien: string; nom: string; maison: string; langue: string }) => Promise<"envoye" | "non-confirmee">;
}

/** Une autre maison NeoHome de la même personne : un nom et l'adresse où elle s'ouvre. */
export interface SavedHouse {
  name: string;
  url: string;
}

/** Adresse tapée par l'utilisateur → adresse http(s) propre, ou une erreur claire. */
export function cleanHouseUrl(raw: string): string {
  const text = raw.trim();
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw Object.assign(new Error("Adresse de maison illisible (exemple : https://maison.exemple.fr)"), { status: 400 });
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw Object.assign(new Error("L'adresse d'une maison commence par https:// (ou http:// sur le réseau local)"), { status: 400 });
  if (u.username || u.password) throw Object.assign(new Error("Pas d'identifiant ni de mot de passe dans l'adresse d'une maison"), { status: 400 });
  u.hash = "";
  u.search = "";
  return u.toString();
}

export interface Appearance {
  palette: string | null;
  accent: string | null;
  /** Fond « verre » : la couleur de l'aurore derrière les cartes. */
  ambiance?: string | null;
  /** Cartes en verre (transparence et flou) ou pleines. */
  glass?: boolean | null;
}
const Slug = z.string().trim().regex(/^[a-z0-9-]{1,30}$/).nullable().default(null);
const AppearanceInput = z.object({ palette: Slug, accent: Slug, ambiance: Slug.optional(), glass: z.boolean().nullable().optional() });

const SavedHouses = z
  .object({ houses: z.array(z.object({ name: z.string().trim().min(1, "Donne un nom à la maison").max(40), url: z.string().trim().min(4).max(300) })).max(12, "12 maisons au plus") })
  .transform(({ houses }) => {
    const out: SavedHouse[] = [];
    for (const h of houses) {
      const url = cleanHouseUrl(h.url);
      if (!out.some((o) => o.url === url)) out.push({ name: h.name, url });
    }
    return out;
  });

const fail = (reply: FastifyReply, err: unknown) => {
  const e = err as Error & { status?: number };
  if (err instanceof z.ZodError) return reply.code(400).send({ error: err.issues[0]?.message && !/^(Required|Invalid)/.test(err.issues[0].message) ? err.issues[0].message : "Données invalides", details: err.issues.map((i) => `${i.path.join(".")} : ${i.message}`) });
  return reply.code(typeof e.status === "number" ? e.status : 500).send({ error: e.message });
};

export function bearerOf(req: FastifyRequest): string | undefined {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(String(req.headers.authorization ?? "").trim());
  return m?.[1];
}

export function cookieOf(req: FastifyRequest, name: string): string | undefined {
  const raw = req.headers.cookie ?? "";
  const m = raw.split(/;\s*/).find((c) => c.startsWith(`${name}=`));
  if (!m) return undefined;
  try {
    return decodeURIComponent(m.slice(name.length + 1));
  } catch {
    return undefined;
  }
}

/** Adresse du visiteur (derrière Caddy : la première de X-Forwarded-For). */
export const ipOf = (req: FastifyRequest) => String(req.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim() || req.ip;
const isHttps = (req: FastifyRequest) => String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() === "https" || req.protocol === "https";

/** Ouvre une session et pose le cookie (httpOnly, SameSite=Lax, Secure derrière https). */
export function startSession(req: FastifyRequest, reply: FastifyReply, auth: Auth, userId: string) {
  const { token, maxAge } = auth.createSession(userId, req.headers["user-agent"]);
  reply.header("set-cookie", `${auth.cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? "; Secure" : ""}`);
}

const clearCookie = (req: FastifyRequest, reply: FastifyReply, auth: Auth) =>
  reply.header("set-cookie", `${auth.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(req) ? "; Secure" : ""}`);

/** Un envoi d'e-mail ne doit pas bloquer l'interface : 20 s au plus. */
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("le serveur d'e-mails ne répond pas")), ms))]);

const Token = z.string().min(10).max(200);

export function registerAccountsApi(app: FastifyInstance, ctx: AccountsContext) {
  const { auth } = ctx;
  if (!app.hasRequestDecorator("user")) app.decorateRequest("user", null);
  // Navigateur : cookie de session. Agent (Nova, scripts) : le même jeton en « Authorization: Bearer ».
  const cookie = (req: FastifyRequest) => cookieOf(req, auth.cookieName) ?? bearerOf(req);
  const actor = (req: FastifyRequest) => req.user?.name ?? "quelqu'un";

  /* ---------- Contrôle d'accès de toute l'API ---------- */
  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (!path.startsWith("/api/")) return;
    const route = req.routeOptions.url ?? path;
    const r = auth.resolve(cookie(req));
    req.user = r && "user" in r ? r.user : null;
    if (isPublic(req.method, route)) return;
    if (!req.user) return reply.code(401).send({ error: r && "error" in r ? r.error : "Connexion requise" });
    const v = authorize(req.user, req.method, route, req.params as Record<string, string>);
    if (!v.ok) return reply.code(403).send({ error: v.error });
  });

  const baseUrl = (req: FastifyRequest) => {
    const set = ctx.site().publicUrl || ctx.publicUrl;
    if (set) return set.replace(/\/+$/, "");
    // Accès à distance allumé : l'appli reçoit l'adresse du relais, qui marche à la maison comme ailleurs.
    const remote = ctx.remoteAddress?.();
    if (remote) return remote;
    const proto = isHttps(req) ? "https" : "http";
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost").split(",")[0]!.trim();
    return `${proto}://${host}`;
  };

  /** Page qui ouvre l'appli iPhone avec l'adresse de la maison (et l'e-mail) déjà remplis. */
  const appPage = (req: FastifyRequest, email?: string | null) => `${baseUrl(req)}/app${email ? `?email=${encodeURIComponent(email)}` : ""}`;

  /** Crée le lien d'invitation (ou de nouveau mot de passe) et tente l'e-mail. */
  async function deliver(req: FastifyRequest, user: UserView, purpose: "invite" | "reset") {
    const { token, expiresAt } = auth.issueLink(user.id, purpose);
    const link = `${baseUrl(req)}/#/invitation?jeton=${token}`;
    const mail: { sent: boolean; error: string | null } = { sent: false, error: null };
    if (!user.email) mail.error = "Pas d'adresse e-mail";
    else if (!ctx.mailer?.configured()) mail.error = "L'envoi d'e-mails n'est pas réglé";
    else {
      try {
        await within(
          ctx.mailer.send(invitationMail({ to: user.email, name: user.name, site: ctx.site().name, link, reset: purpose === "reset", hours: INVITE_HOURS, guest: user.role === "guest" ? { from: user.validFrom, to: user.validTo } : undefined, appLink: appPage(req, user.email) })),
          20_000,
        );
        mail.sent = true;
      } catch (err) {
        mail.error = `L'e-mail n'est pas parti (${(err as Error).message})`;
      }
    }
    return { user: auth.get(user.id), link, expiresAt, mail };
  }

  async function tabletLink(req: FastifyRequest, user: UserView) {
    const { token, expiresAt } = auth.issueLink(user.id, "tablet");
    const link = `${baseUrl(req)}/#/tablette?jeton=${token}`;
    const qr = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { user: auth.get(user.id), link, expiresAt, qr };
  }

  /** QR code d'accès d'une personne sans e-mail : la page « Rejoindre » de la maison, à scanner. */
  async function joinLink(req: FastifyRequest, user: UserView) {
    const { token, expiresAt } = auth.issueLink(user.id, "join");
    const base = baseUrl(req);
    const link = `${base}/#/rejoindre?jeton=${token}`;
    const qr = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    // L'appli iPhone n'accepte que le https : sans accès à distance (ou adresse publique), le QR ne marche
    // que dans le navigateur, à la maison.
    return { user: auth.get(user.id), link, expiresAt, qr, join: true, appReady: base.startsWith("https://") };
  }

  /* ---------- Connexion ---------- */
  app.get("/api/auth", async (req) => {
    const r = auth.resolve(cookie(req));
    const user = r && "user" in r ? r.user : null;
    const needsAdmin = auth.needsAdmin();
    return {
      mode: auth.mode,
      loggedIn: Boolean(user),
      setupDone: ctx.setupDone(),
      needsAdmin,
      legacyPassword: needsAdmin && auth.hasLegacyPassword(),
      site: ctx.site().name,
      user: user ? publicPrincipal(user) : null,
      error: r && "error" in r ? r.error : null,
    };
  });

  app.post("/api/auth/login", async (req, reply) => {
    try {
      const b = z.object({ email: z.string().max(200), password: z.string().max(200) }).parse(req.body ?? {});
      // Petite pause : décourage les essais en rafale.
      await new Promise((r) => setTimeout(r, 300));
      const r = auth.login(b.email, b.password, ipOf(req));
      if (!r.ok) return reply.code(r.status).send({ error: r.error });
      startSession(req, reply, auth, r.user.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/auth/logout", async (req, reply) => {
    auth.endSession(cookie(req));
    clearCookie(req, reply, auth);
    return { ok: true };
  });

  /** Installation existante, sans compte : crée l'administrateur (avec l'ancien mot de passe s'il existe). */
  app.post("/api/auth/first-admin", async (req, reply) => {
    try {
      if (!auth.needsAdmin()) return reply.code(409).send({ error: "Le compte administrateur existe déjà" });
      const b = z.object({ name: z.string(), email: z.string(), password: z.string().max(200), legacyPassword: z.string().max(200).optional() }).parse(req.body ?? {});
      if (auth.hasLegacyPassword()) {
        const ip = ipOf(req);
        if (auth.limited("ancien-mot-de-passe", ip)) return reply.code(429).send({ error: "Trop d'essais. Réessaie dans un quart d'heure." });
        await new Promise((r) => setTimeout(r, 300));
        if (!auth.checkLegacyPassword(b.legacyPassword ?? "")) {
          auth.recordFailure("ancien-mot-de-passe", ip);
          auth.audit("Création du compte administrateur refusée", `Ancien mot de passe incorrect (adresse ${ip})`, "error");
          return reply.code(403).send({ error: "L'ancien mot de passe de NeoHome est incorrect" });
        }
      }
      const user = auth.createUser({ name: b.name, email: b.email, role: "admin" }, { status: "active", password: b.password });
      auth.forgetLegacyPassword();
      auth.audit("Compte administrateur créé", `${user.name} (${user.email}) administre maintenant NeoHome`, "ok");
      startSession(req, reply, auth, user.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Invitation : choisir son mot de passe ---------- */
  app.get<{ Querystring: { jeton?: string } }>("/api/auth/invitation", async (req, reply) => {
    const i = auth.invitation(req.query.jeton ?? "");
    if (!i) return reply.code(410).send({ error: "Ce lien a expiré ou a déjà servi. Demande un nouveau lien à l'administrateur." });
    return { ...i, site: ctx.site().name };
  });

  app.post("/api/auth/invitation", async (req, reply) => {
    try {
      const b = z.object({ token: Token, password: z.string().max(200) }).parse(req.body ?? {});
      const reset = auth.invitation(b.token)?.purpose === "reset";
      const user = auth.acceptInvitation(b.token, b.password);
      auth.audit(reset ? `${user.name} a choisi un nouveau mot de passe` : `${user.name} a activé son compte`, `${user.email ?? ""} · ${roleLabel(user.role)}`, "ok");
      startSession(req, reply, auth, user.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- QR code d'accès : la personne scanne, elle est dans la maison ---------- */
  app.get<{ Querystring: { jeton?: string } }>("/api/auth/join", async (req, reply) => {
    const i = auth.joinInfo(req.query.jeton ?? "");
    if (!i) return reply.code(410).send({ error: "Ce QR code a expiré ou a déjà servi. Demande-en un nouveau à la personne qui gère la maison." });
    return { ...i, site: ctx.site().name };
  });

  app.post("/api/auth/join", async (req, reply) => {
    try {
      const { token } = z.object({ token: Token }).parse(req.body ?? {});
      const ip = ipOf(req);
      if (auth.limited("rejoindre", ip)) return reply.code(429).send({ error: "Trop d'essais. Réessaie dans un quart d'heure." });
      const user = auth.redeemJoin(token);
      if (!user) {
        auth.recordFailure("rejoindre", ip);
        return reply.code(410).send({ error: "Ce QR code a expiré ou a déjà servi. Demande-en un nouveau à la personne qui gère la maison." });
      }
      auth.audit(`${user.name} a rejoint la maison`, `Par QR code · ${roleLabel(user.role)} · ${String(req.headers["user-agent"] ?? "").slice(0, 80)}`, "ok");
      startSession(req, reply, auth, user.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /**
   * Mot de passe oublié, demandé par la personne elle-même : un lien d'une heure part à son adresse, par l'envoi
   * d'e-mails de la maison s'il est réglé, sinon par Neovation (seulement vers une adresse déjà confirmée).
   * La réponse est la même que l'adresse ait un compte ou non : on ne peut pas s'en servir pour deviner qui est inscrit.
   */
  app.post("/api/auth/forgot", async (req, reply) => {
    try {
      const b = z.object({ email: z.string().trim().max(200), langue: z.enum(["fr", "en", "de", "es"]).optional().catch(undefined) }).parse(req.body ?? {});
      const ip = ipOf(req);
      if (auth.limited("oubli", ip)) return reply.code(429).send({ error: "Trop de demandes. Réessaie dans un quart d'heure." });
      auth.recordFailure("oubli", ip);
      const voie = ctx.mailer?.configured() ? "maison" : ctx.motDePasse ? "neovation" : "aucune";
      const user = b.email.includes("@") ? auth.activeByEmail(b.email) : null;
      if (user?.email && voie !== "aucune") {
        const { token } = auth.issueLink(user.id, "reset", FORGOT_HOURS * 3600e3);
        const link = `${baseUrl(req)}/#/invitation?jeton=${token}`;
        const email = user.email;
        const send =
          voie === "maison"
            ? within(ctx.mailer!.send(invitationMail({ to: email, name: user.name, site: ctx.site().name, link, reset: true, hours: FORGOT_HOURS })), 20_000).then(() => "envoye" as const)
            : ctx.motDePasse!({ to: email, lien: link, nom: user.name, maison: ctx.site().name, langue: b.langue ?? "fr" });
        // Sans attendre : la réponse ne doit pas trahir, par sa durée, qu'un compte existe.
        void send
          .then((r) => auth.audit("Mot de passe oublié", r === "envoye" ? `Lien d'une heure envoyé à ${email}` : `${email} n'est pas confirmée : rien n'est parti`, r === "envoye" ? "ok" : "info"))
          .catch((e: Error) => auth.audit("Mot de passe oublié", `L'e-mail pour ${email} n'est pas parti (${e.message})`, "error"));
      }
      return { ok: true, envoi: voie !== "aucune" };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /** Tablette murale : le lien (à usage unique) devient une session longue. */
  app.post("/api/auth/tablet", async (req, reply) => {
    try {
      const { token } = z.object({ token: Token }).parse(req.body ?? {});
      const ip = ipOf(req);
      if (auth.limited("tablette", ip)) return reply.code(429).send({ error: "Trop d'essais. Réessaie dans un quart d'heure." });
      const user = auth.redeemTablet(token);
      if (!user) {
        auth.recordFailure("tablette", ip);
        return reply.code(410).send({ error: "Ce lien de tablette a expiré ou a déjà servi. Demande un nouveau lien à l'administrateur." });
      }
      auth.audit(`Tablette « ${user.name} » connectée`, `Depuis l'adresse ${ip}`, "ok");
      startSession(req, reply, auth, user.id);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Mon profil ---------- */
  /* ---------- Appli iPhone ---------- */
  // Lien (et QR code) vers /app pour connecter l'iPhone sans rien taper.
  app.get("/api/app-link", async (req) => {
    const link = appPage(req, req.user!.email);
    const qr = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { link, qr };
  });
  // Page publique : un bouton qui ouvre l'appli (neohome://connect?server=…&email=…).
  app.get<{ Querystring: { email?: string } }>("/app", async (req, reply) => {
    const email = typeof req.query.email === "string" && /^[^\s@<>"']{1,100}@[^\s@<>"']{1,200}$/.test(req.query.email) ? req.query.email : "";
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(appOpenPage(baseUrl(req), email, ctx.site().name));
  });

  app.get("/api/me", async (req) => ({ ...publicPrincipal(req.user!), mode: auth.mode, lastLoginAt: auth.get(req.user!.id)?.lastLoginAt ?? null }));

  /* Mes maisons : les autres NeoHome de ce compte, pour passer de l'une à l'autre depuis l'appli web. */
  app.get("/api/me/houses", async (req) => ({ houses: ctx.houses?.get(req.user!.id) ?? [] }));

  app.put("/api/me/houses", async (req, reply) => {
    try {
      if (!ctx.houses) return reply.code(409).send({ error: "Indisponible sur ce serveur" });
      const list = SavedHouses.parse(req.body ?? {});
      ctx.houses.set(req.user!.id, list);
      return { houses: list };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* Apparence : thème et couleur d'accentuation du compte, pour les retrouver sur chaque écran. */
  app.get("/api/me/appearance", async (req) => ctx.appearance?.get(req.user!.id) ?? { palette: null, accent: null });

  app.put("/api/me/appearance", async (req, reply) => {
    try {
      if (!ctx.appearance) return reply.code(409).send({ error: "Indisponible sur ce serveur" });
      const input = AppearanceInput.parse(req.body ?? {});
      // Une appli plus ancienne n'envoie que thème et accent : on garde le reste.
      const before = ctx.appearance.get(req.user!.id);
      const value: Appearance = { ...before, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) };
      ctx.appearance.set(req.user!.id, value);
      return value;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put("/api/me", async (req, reply) => {
    try {
      if (auth.mode === "proxy") return reply.code(409).send({ error: "En mode proxy, il n'y a pas de compte NeoHome à modifier" });
      const { name } = z.object({ name: z.string() }).parse(req.body ?? {});
      auth.setName(req.user!.id, name);
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/me/password", async (req, reply) => {
    try {
      if (auth.mode === "proxy") return reply.code(409).send({ error: "En mode proxy, le mot de passe se règle sur le proxy (Caddy)" });
      const b = z.object({ current: z.string().max(200), password: z.string().max(200) }).parse(req.body ?? {});
      const u = req.user!;
      const ip = ipOf(req);
      if (auth.limited(`mdp:${u.id}`, ip)) return reply.code(429).send({ error: "Trop d'essais. Réessaie dans un quart d'heure." });
      if (!auth.checkPassword(u.id, b.current)) {
        auth.recordFailure(`mdp:${u.id}`, ip);
        return reply.code(403).send({ error: "Mot de passe actuel incorrect" });
      }
      auth.setPassword(u.id, b.password);
      // Les autres appareils connectés avec l'ancien mot de passe sont déconnectés.
      auth.endOtherSessions(u.id, u.session);
      auth.audit(`${u.name} a changé son mot de passe`, "Ses autres appareils ont été déconnectés", "info");
      return { ok: true };
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Changer d'adresse e-mail (faute de frappe à l'installation, nouvelle adresse) : le mot de passe actuel
  // est demandé, comme pour en changer. La nouvelle adresse devra être confirmée pour l'accès à distance.
  app.post("/api/me/email", async (req, reply) => {
    try {
      if (auth.mode === "proxy") return reply.code(409).send({ error: "En mode proxy, il n'y a pas de compte NeoHome à modifier" });
      const b = z.object({ email: z.string().max(200), current: z.string().max(200) }).parse(req.body ?? {});
      const u = req.user!;
      if (u.role === "tablet") return reply.code(409).send({ error: "Une tablette n'a pas d'adresse e-mail" });
      const ip = ipOf(req);
      if (auth.limited(`mdp:${u.id}`, ip)) return reply.code(429).send({ error: "Trop d'essais. Réessaie dans un quart d'heure." });
      if (!auth.checkPassword(u.id, b.current)) {
        auth.recordFailure(`mdp:${u.id}`, ip);
        return reply.code(403).send({ error: "Mot de passe actuel incorrect" });
      }
      const before = u.email;
      const email = auth.setEmail(u.id, b.email);
      auth.audit(`${u.name} a changé son adresse e-mail`, `${before ?? "aucune"} → ${email}`, "info");
      return { ok: true, email };
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Comptes (administrateur) ---------- */
  app.get("/api/users", async () => ({ users: auth.list(), mail: { configured: Boolean(ctx.mailer?.configured()) }, mode: auth.mode }));

  app.post("/api/users", async (req, reply) => {
    try {
      if (auth.mode === "proxy") return reply.code(409).send({ error: "Les comptes ne servent qu'en mode builtin (voir docs/comptes.md)" });
      const user = auth.createUser(req.body);
      if (!user.email) {
        const j = await joinLink(req, user);
        auth.audit(`QR code d'accès pour ${user.name}`, `${actor(req)} a créé un accès ${roleLabel(user.role)} par QR code (valable ${JOIN_HOURS} h, une seule fois)`, "ok");
        return reply.code(201).send(j);
      }
      const r = await deliver(req, user, "invite");
      auth.audit(`Invitation de ${user.name}`, `${actor(req)} a invité ${user.email} (${roleLabel(user.role)})${r.mail.sent ? ", e-mail envoyé" : ", lien à transmettre à la main"}`, "ok");
      return reply.code(201).send(r);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/users/:id", async (req, reply) => {
    try {
      const { user, before } = auth.updateUser(req.params.id, req.body);
      if (before.role !== user.role || before.scope !== user.scope) {
        auth.audit(`Rôle de ${user.name} changé`, `${roleLabel(before.role === "tablet" ? (before.scope as "member" | "guest") : before.role)} → ${roleLabel(user.role === "tablet" ? (user.scope as "member" | "guest") : user.role)}, par ${actor(req)}`, "info");
      }
      return user;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>("/api/users/:id/resend", async (req, reply) => {
    try {
      const user = auth.get(req.params.id);
      if (!user) return reply.code(404).send({ error: "Compte inconnu" });
      if (user.status === "revoked" || user.status === "expired") return reply.code(409).send({ error: "Ce compte n'a plus accès : crée une nouvelle invitation" });
      if (user.role === "tablet") {
        const r = await tabletLink(req, user);
        auth.audit(`Nouveau lien pour la tablette « ${user.name} »`, `Par ${actor(req)}`, "info");
        return r;
      }
      if (!user.email) {
        const j = await joinLink(req, user);
        auth.audit(`Nouveau QR code d'accès pour ${user.name}`, `Par ${actor(req)}`, "info");
        return j;
      }
      const purpose = user.status === "invited" ? "invite" : "reset";
      const r = await deliver(req, user, purpose);
      auth.audit(purpose === "invite" ? `Invitation renvoyée à ${user.name}` : `Lien de nouveau mot de passe pour ${user.name}`, `Par ${actor(req)}${r.mail.sent ? ", e-mail envoyé" : ", lien à transmettre à la main"}`, "info");
      return r;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>("/api/users/:id/revoke", async (req, reply) => {
    try {
      const user = auth.revoke(req.params.id, req.user?.id);
      auth.audit(`Accès de ${user.name} révoqué`, `Par ${actor(req)} : connexions fermées, alertes sur téléphone coupées`, "info");
      return user;
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/users/:id", async (req, reply) => {
    try {
      const user = auth.get(req.params.id);
      auth.remove(req.params.id);
      if (user) auth.audit(`Compte de ${user.name} supprimé`, `Par ${actor(req)}`, "info");
      return reply.code(204).send();
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/tablets", async (req, reply) => {
    try {
      if (auth.mode === "proxy") return reply.code(409).send({ error: "Les tablettes ont besoin du mode builtin (voir docs/comptes.md)" });
      const user = auth.createTablet(req.body);
      const r = await tabletLink(req, user);
      auth.audit(`Tablette « ${user.name} » ajoutée`, `Par ${actor(req)}, portée ${roleLabel(user.scope === "member" ? "member" : "guest")}`, "ok");
      return reply.code(201).send(r);
    } catch (err) {
      return fail(reply, err);
    }
  });

  /* ---------- Envoi des e-mails (administrateur) ---------- */
  app.get("/api/settings/mail", async () => ctx.mailer?.publicSettings() ?? null);
  app.put("/api/settings/mail", async (req, reply) => {
    try {
      if (!ctx.mailer) return reply.code(404).send({ error: "Indisponible" });
      return ctx.mailer.save(req.body);
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post("/api/settings/mail/test", async (req, reply) => {
    try {
      if (!ctx.mailer?.configured()) return reply.code(409).send({ error: "Règle d'abord le serveur d'envoi" });
      const { to } = z.object({ to: z.string().trim().email("Adresse e-mail invalide").max(200).optional() }).parse(req.body ?? {});
      const dest = to ?? req.user?.email;
      if (!dest) return reply.code(400).send({ error: "Indique l'adresse à laquelle envoyer l'essai" });
      await within(ctx.mailer.send({ to: dest, subject: `Essai d'envoi — ${ctx.site().name}`, text: `Bonjour,\n\nCet e-mail de test prouve que NeoHome sait envoyer les invitations.\n\n${ctx.site().name}` }), 20_000);
      return { ok: true, to: dest };
    } catch (err) {
      return reply.code(502).send({ error: `L'envoi a échoué : ${(err as Error).message}` });
    }
  });
}

export type { Principal };

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Page « Ouvrir dans l'appli » : lien neohome://connect avec l'adresse de la maison. */
export function appOpenPage(server: string, email: string, site: string): string {
  const deep = `neohome://connect?server=${encodeURIComponent(server)}${email ? `&email=${encodeURIComponent(email)}` : ""}`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>NeoHome — ${escHtml(site)}</title><meta name="theme-color" content="#11161d">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#11161d;color:#f3f5f8;font:17px/1.5 -apple-system,system-ui,sans-serif}
main{max-width:420px;padding:32px 24px;text-align:center}h1{font-size:28px;margin:12px 0 4px}p{color:#aeb7c2;margin:8px 0}
.logo{width:84px;height:84px;border-radius:21px;background:#1b2430;border:1px solid #2a3442;display:inline-grid;place-items:center;font-size:42px}
a.btn{display:block;margin:28px 0 12px;padding:16px;border-radius:14px;background:#e8590c;color:#fff;font-weight:700;text-decoration:none}
.small{font-size:14px;color:#7d8794}code{color:#f3f5f8}</style></head><body><main>
<div class="logo">🏠</div><h1>NeoHome</h1><p>${escHtml(site)}</p>
<a class="btn" href="${escHtml(deep)}">Ouvrir dans l'appli</a>
<p class="small">L'appli s'ouvre avec l'adresse de la maison déjà remplie${email ? " et ton e-mail" : ""} : il ne reste que le mot de passe.</p>
<p class="small">Rien ne se passe ? Installe d'abord l'appli NeoHome sur ton iPhone, puis touche à nouveau le bouton. Adresse à saisir à la main sinon :<br><code>${escHtml(server)}</code></p>
</main></body></html>`;
}
