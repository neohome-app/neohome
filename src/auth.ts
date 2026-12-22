import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { houseTz } from "./tz.js";
import { z } from "zod";
import type { Store } from "./store/db.js";

/**
 * Comptes et connexion. Deux modes :
 *  - builtin : comptes NeoHome (email + mot de passe), créés par l'administrateur sur invitation ;
 *  - proxy   : l'authentification est faite en amont (Caddy, Traefik…), NeoHome ne demande rien
 *              et considère chaque visiteur comme l'administrateur (fonctionnement historique).
 *
 * Rôles :
 *  - admin  : tout ;
 *  - member : la famille, voit tout et pilote, sans les comptes ni les réglages techniques ;
 *  - guest  : un invité (location), quelques pièces, dans une fourchette de températures, pour une période ;
 *  - tablet : une tablette murale (pas une personne), avec la portée d'un membre ou d'un invité.
 *
 * Jetons (session, invitation, tablette) : 32 octets aléatoires, seule leur empreinte SHA-256 est gardée.
 */
export type AuthMode = "builtin" | "proxy";
export type Role = "admin" | "member" | "guest" | "tablet";
/** Ce qu'un compte a le droit de faire (une tablette prend la portée choisie à sa création). */
export type Scope = "admin" | "member" | "guest";
export type UserStatus = "invited" | "active" | "expired" | "revoked";

declare module "fastify" {
  interface FastifyRequest {
    /** Compte à l'origine de la requête (rempli par le contrôle d'accès de l'API). */
    user: Principal | null;
  }
}

export interface Bounds {
  min: number;
  max: number;
}

export interface Principal {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  scope: Scope;
  /** Pièces autorisées (portée invité). */
  rooms: string[];
  bounds: Bounds;
  validFrom: number | null;
  validTo: number | null;
  /** Empreinte de la session en cours (null en mode proxy). */
  session: string | null;
}

interface UserRow {
  id: string;
  email: string | null;
  name: string;
  role: Role;
  status: "invited" | "active" | "revoked";
  password_hash: string | null;
  created_at: number;
  last_login_at: number | null;
  valid_from: number | null;
  valid_to: number | null;
  rooms_json: string | null;
  min_temp: number | null;
  max_temp: number | null;
  tablet_scope: "member" | "guest" | null;
}

export interface UserView {
  id: string;
  name: string;
  email: string | null;
  role: Role;
  scope: Scope;
  status: UserStatus;
  createdAt: number;
  lastLoginAt: number | null;
  validFrom: number | null;
  validTo: number | null;
  rooms: string[];
  bounds: Bounds;
  /** Lien d'invitation (ou de tablette) encore utilisable jusqu'à cette date. */
  linkExpiresAt: number | null;
}

export type TokenPurpose = "invite" | "reset" | "tablet" | "join";

const COOKIE = "nh_session";
const DAY = 864e5;
const SESSION_DAYS = 30;
/** Les navigateurs plafonnent la durée d'un cookie à 400 jours. */
const TABLET_DAYS = 400;
export const INVITE_HOURS = 72;
/** Lien « mot de passe oublié » demandé par la personne elle-même : une heure seulement. */
export const FORGOT_HOURS = 1;
export const TABLET_LINK_DAYS = 7;
/** QR code d'accès d'une personne sans e-mail : 24 h, une seule fois. */
export const JOIN_HOURS = 24;
export const PASSWORD_MIN = 10;
export const DEFAULT_BOUNDS: Bounds = { min: 17, max: 21 };
const RATE_WINDOW = 15 * 60e3;
const RATE_MAX = 5;
const RATE_MAX_EMAIL = 20;

const ROLE_FR: Record<Role, string> = { admin: "administrateur", member: "famille", guest: "invité", tablet: "tablette" };
export const roleLabel = (r: Role) => ROLE_FR[r];

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/* ---------- Mots de passe et jetons ---------- */

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  // Sans empreinte, on calcule quand même : même durée qu'un vrai essai.
  const [salt, hash] = (stored ?? `${"0".repeat(32)}:${"0".repeat(128)}`).split(":");
  const got = scryptSync(password, salt ?? "", 64);
  const want = Buffer.from(hash ?? "", "hex");
  return got.length === want.length && timingSafeEqual(got, want) && Boolean(stored);
}

export const newToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export function checkNewPassword(password: string) {
  if (password.length < PASSWORD_MIN) throw httpError(400, `Le mot de passe doit faire au moins ${PASSWORD_MIN} caractères`);
  if (password.length > 200) throw httpError(400, "Mot de passe trop long");
}

const normEmail = (e: string) => e.trim().toLowerCase();
const clampBounds = (b: Partial<Bounds> | undefined): Bounds => {
  const min = Math.max(5, Math.min(28, b?.min ?? DEFAULT_BOUNDS.min));
  const max = Math.max(5, Math.min(28, b?.max ?? DEFAULT_BOUNDS.max));
  if (min > max) throw httpError(400, "La température minimale doit être inférieure à la maximale");
  return { min, max };
};

/* ---------- Saisies ---------- */

const Email = z.string().trim().toLowerCase().email("Adresse e-mail invalide").max(200);
const Name = z.string().trim().min(1, "Indique un nom").max(80);
const GuestFields = {
  validFrom: z.number().int().positive().nullable().optional(),
  validTo: z.number().int().positive().nullable().optional(),
  rooms: z.array(z.string().min(1).max(80)).max(60).optional(),
  min: z.number().min(5).max(28).optional(),
  max: z.number().min(5).max(28).optional(),
};
/** Sans e-mail : la personne rejoint la maison en scannant un QR code (lien « join »), sans mot de passe. */
export const NewUserInput = z.object({ name: Name, email: z.union([Email, z.literal("").transform(() => undefined)]).optional(), role: z.enum(["admin", "member", "guest"]), ...GuestFields });
export const PatchUserInput = z.object({ name: Name.optional(), role: z.enum(["admin", "member", "guest"]).optional(), scope: z.enum(["member", "guest"]).optional(), ...GuestFields });
export const NewTabletInput = z.object({ name: Name, scope: z.enum(["member", "guest"]), rooms: GuestFields.rooms, min: GuestFields.min, max: GuestFields.max });

export interface AuthOptions {
  now?: () => number;
}

export class Auth {
  private readonly failures = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(
    private readonly store: Store,
    readonly mode: AuthMode,
    opts: AuthOptions = {},
  ) {
    this.now = opts.now ?? (() => Date.now());
  }

  get cookieName() {
    return COOKIE;
  }

  /* ---------- Ancien mot de passe unique (avant les comptes) ---------- */

  hasLegacyPassword(): boolean {
    return Boolean(this.store.setting<string | null>("auth.password", null));
  }

  checkLegacyPassword(password: string): boolean {
    return verifyPassword(password, this.store.setting<string | null>("auth.password", null));
  }

  /** Une fois l'administrateur créé, l'ancien mot de passe et l'ancienne clé de session ne servent plus. */
  forgetLegacyPassword() {
    this.store.db.prepare("DELETE FROM settings WHERE key IN ('auth.password', 'auth.secret')").run();
  }

  /* ---------- Comptes ---------- */

  userCount(): number {
    return (this.store.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role != 'tablet'").get() as { n: number }).n;
  }

  /** Mode builtin sans aucun compte : il faut créer l'administrateur avant tout. */
  needsAdmin(): boolean {
    return this.mode === "builtin" && this.userCount() === 0;
  }

  private row(id: string): UserRow | undefined {
    return this.store.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
  }

  /** Le compte actif qui porte cette adresse (mot de passe oublié), sans rien dire s'il n'existe pas. */
  activeByEmail(email: string): UserView | null {
    const u = this.byEmail(email);
    return u && u.status === "active" && u.role !== "tablet" ? this.get(u.id) : null;
  }

  private byEmail(email: string): UserRow | undefined {
    return this.store.db.prepare("SELECT * FROM users WHERE email = ?").get(normEmail(email)) as UserRow | undefined;
  }

  private statusOf(u: UserRow, now = this.now()): UserStatus {
    if (u.status === "revoked") return "revoked";
    if (u.role === "guest" && u.valid_to !== null && now >= u.valid_to) return "expired";
    return u.status;
  }

  private scopeOf(u: UserRow): Scope {
    if (u.role === "tablet") return u.tablet_scope ?? "guest";
    return u.role;
  }

  private view(u: UserRow): UserView {
    const link = this.store.db
      .prepare("SELECT MAX(expires_at) AS exp FROM user_tokens WHERE user_id = ? AND used_at IS NULL AND expires_at > ?")
      .get(u.id, this.now()) as { exp: number | null };
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      scope: this.scopeOf(u),
      status: this.statusOf(u),
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at,
      validFrom: u.valid_from,
      validTo: u.valid_to,
      rooms: u.rooms_json ? (JSON.parse(u.rooms_json) as string[]) : [],
      bounds: { min: u.min_temp ?? DEFAULT_BOUNDS.min, max: u.max_temp ?? DEFAULT_BOUNDS.max },
      linkExpiresAt: link.exp,
    };
  }

  list(): UserView[] {
    const rows = this.store.db.prepare("SELECT * FROM users ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'member' THEN 1 WHEN 'guest' THEN 2 ELSE 3 END, name COLLATE NOCASE").all() as UserRow[];
    return rows.map((r) => this.view(r));
  }

  get(id: string): UserView | null {
    const r = this.row(id);
    return r ? this.view(r) : null;
  }

  private activeAdmins(): number {
    return (this.store.db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'").get() as { n: number }).n;
  }

  /** Réglages propres aux invités et tablettes « invité » : période, pièces, températures. */
  private guestColumns(scope: Scope, input: { validFrom?: number | null; validTo?: number | null; rooms?: string[]; min?: number; max?: number }, isTablet: boolean, current?: UserRow) {
    if (scope !== "guest") return { valid_from: null, valid_to: null, rooms_json: null, min_temp: null, max_temp: null };
    const validFrom = input.validFrom !== undefined ? input.validFrom : (current?.valid_from ?? null);
    const validTo = input.validTo !== undefined ? input.validTo : (current?.valid_to ?? null);
    if (!isTablet) {
      if (!validFrom || !validTo) throw httpError(400, "Indique la date d'arrivée et la date de départ de l'invité");
      if (validTo <= validFrom) throw httpError(400, "La date de départ doit suivre la date d'arrivée");
    }
    const rooms = input.rooms ?? (current?.rooms_json ? (JSON.parse(current.rooms_json) as string[]) : []);
    if (!rooms.length) throw httpError(400, "Choisis au moins une pièce");
    const b = clampBounds({ min: input.min ?? current?.min_temp ?? undefined, max: input.max ?? current?.max_temp ?? undefined });
    return { valid_from: isTablet ? null : validFrom, valid_to: isTablet ? null : validTo, rooms_json: JSON.stringify([...new Set(rooms)]), min_temp: b.min, max_temp: b.max };
  }

  createUser(input: unknown, opts: { status?: "invited" | "active"; password?: string } = {}): UserView {
    const b = NewUserInput.parse(input);
    if (!b.email && b.role === "admin") throw httpError(400, "Un administrateur a besoin d'une adresse e-mail");
    if (!b.email && opts.password !== undefined) throw httpError(400, "Indique une adresse e-mail");
    if (b.email && this.byEmail(b.email)) throw httpError(409, "Cette adresse a déjà un compte");
    if (opts.password !== undefined) checkNewPassword(opts.password);
    const g = this.guestColumns(b.role, b, false);
    const id = randomUUID();
    this.store.db
      .prepare(
        `INSERT INTO users (id, email, name, role, status, password_hash, created_at, valid_from, valid_to, rooms_json, min_temp, max_temp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, b.email ?? null, b.name, b.role, opts.status ?? "invited", opts.password !== undefined ? hashPassword(opts.password) : null, this.now(), g.valid_from, g.valid_to, g.rooms_json, g.min_temp, g.max_temp);
    return this.get(id)!;
  }

  createTablet(input: unknown): UserView {
    const b = NewTabletInput.parse(input);
    const g = this.guestColumns(b.scope, b, true);
    const id = randomUUID();
    this.store.db
      .prepare(
        `INSERT INTO users (id, email, name, role, status, created_at, rooms_json, min_temp, max_temp, tablet_scope)
         VALUES (?, NULL, ?, 'tablet', 'active', ?, ?, ?, ?, ?)`,
      )
      .run(id, b.name, this.now(), g.rooms_json, g.min_temp, g.max_temp, b.scope);
    return this.get(id)!;
  }

  updateUser(id: string, input: unknown): { user: UserView; before: UserView } {
    const u = this.row(id);
    if (!u) throw httpError(404, "Compte inconnu");
    const before = this.view(u);
    const b = PatchUserInput.parse(input);
    if (u.role === "tablet" && b.role) throw httpError(400, "Une tablette garde son rôle ; change plutôt sa portée");
    const role: Role = u.role === "tablet" ? "tablet" : (b.role ?? u.role);
    const tabletScope = u.role === "tablet" ? (b.scope ?? u.tablet_scope ?? "guest") : null;
    const scope: Scope = role === "tablet" ? tabletScope! : (role as Scope);
    if (u.role === "admin" && role !== "admin" && u.status === "active" && this.activeAdmins() <= 1) throw httpError(409, "Il faut garder au moins un administrateur");
    const g = this.guestColumns(scope, b, role === "tablet", u);
    this.store.db
      .prepare("UPDATE users SET name = ?, role = ?, tablet_scope = ?, valid_from = ?, valid_to = ?, rooms_json = ?, min_temp = ?, max_temp = ? WHERE id = ?")
      .run(b.name ?? u.name, role, tabletScope, g.valid_from, g.valid_to, g.rooms_json, g.min_temp, g.max_temp, id);
    return { user: this.get(id)!, before };
  }

  /** Mon compte : nouvelle adresse e-mail (connexion, liens d'invitation et de mot de passe oublié). */
  setEmail(id: string, email: string): string {
    const e = Email.parse(email);
    const other = this.byEmail(e);
    if (other && other.id !== id) throw httpError(409, "Cette adresse a déjà un compte");
    this.store.db.prepare("UPDATE users SET email = ? WHERE id = ?").run(e, id);
    return e;
  }

  setName(id: string, name: string) {
    this.store.db.prepare("UPDATE users SET name = ? WHERE id = ?").run(Name.parse(name), id);
  }

  setPassword(id: string, password: string) {
    checkNewPassword(password);
    this.store.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hashPassword(password), id);
  }

  checkPassword(id: string, password: string): boolean {
    return verifyPassword(password, this.row(id)?.password_hash);
  }

  /** Révoque : plus aucune connexion, sessions, liens et alertes sur téléphone supprimés tout de suite. */
  revoke(id: string, by?: string) {
    const u = this.row(id);
    if (!u) throw httpError(404, "Compte inconnu");
    if (by === id) throw httpError(409, "Tu ne peux pas révoquer ton propre compte");
    if (u.role === "admin" && u.status === "active" && this.activeAdmins() <= 1) throw httpError(409, "Il faut garder au moins un administrateur");
    this.store.db.prepare("UPDATE users SET status = 'revoked' WHERE id = ?").run(id);
    this.forget(id);
    return this.get(id)!;
  }

  /** Supprime un compte révoqué ou expiré (il disparaît de la liste). */
  remove(id: string) {
    const u = this.row(id);
    if (!u) throw httpError(404, "Compte inconnu");
    const st = this.statusOf(u);
    if (st !== "revoked" && st !== "expired") throw httpError(409, "Révoque d'abord ce compte");
    this.forget(id);
    this.store.db.prepare("DELETE FROM users WHERE id = ?").run(id);
  }

  private forget(id: string) {
    this.store.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    this.store.db.prepare("DELETE FROM user_tokens WHERE user_id = ?").run(id);
    this.store.db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?").run(id);
  }

  /* ---------- Liens à usage unique : invitation, nouveau mot de passe, tablette ---------- */

  issueLink(id: string, purpose: TokenPurpose, ttlMs?: number): { token: string; expiresAt: number } {
    const u = this.row(id);
    if (!u) throw httpError(404, "Compte inconnu");
    if (u.status === "revoked") throw httpError(409, "Ce compte est révoqué");
    // Un nouveau lien remplace les précédents.
    this.store.db.prepare("DELETE FROM user_tokens WHERE user_id = ?").run(id);
    const token = newToken();
    const now = this.now();
    const expiresAt = now + (ttlMs ?? (purpose === "tablet" ? TABLET_LINK_DAYS * DAY : purpose === "join" ? JOIN_HOURS * 3600e3 : INVITE_HOURS * 3600e3));
    this.store.db.prepare("INSERT INTO user_tokens (token_hash, user_id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(tokenHash(token), id, purpose, now, expiresAt);
    return { token, expiresAt };
  }

  private link(token: string, purposes: TokenPurpose[]): { row: { token_hash: string; user_id: string; purpose: TokenPurpose }; user: UserRow } | null {
    if (!token || token.length > 200) return null;
    const row = this.store.db
      .prepare("SELECT token_hash, user_id, purpose FROM user_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?")
      .get(tokenHash(token), this.now()) as { token_hash: string; user_id: string; purpose: TokenPurpose } | undefined;
    if (!row || !purposes.includes(row.purpose)) return null;
    const user = this.row(row.user_id);
    if (!user || this.statusOf(user) === "revoked" || this.statusOf(user) === "expired") return null;
    return { row, user };
  }

  invitation(token: string): { name: string; email: string | null; purpose: TokenPurpose; role: Role } | null {
    const l = this.link(token, ["invite", "reset"]);
    return l ? { name: l.user.name, email: l.user.email, purpose: l.row.purpose, role: l.user.role } : null;
  }

  /** Le lien d'invitation choisi : mot de passe enregistré, compte actif, lien consommé. */
  acceptInvitation(token: string, password: string): UserView {
    const l = this.link(token, ["invite", "reset"]);
    if (!l) throw httpError(410, "Ce lien a expiré ou a déjà servi. Demande un nouveau lien à l'administrateur.");
    checkNewPassword(password);
    this.store.db.prepare("UPDATE users SET password_hash = ?, status = 'active' WHERE id = ?").run(hashPassword(password), l.user.id);
    this.store.db.prepare("UPDATE user_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL").run(this.now(), l.user.id);
    this.store.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(l.user.id);
    return this.get(l.user.id)!;
  }

  /** QR code d'accès encore valable : à qui il est destiné (sans le consommer). */
  joinInfo(token: string): { name: string; role: Role } | null {
    const l = this.link(token, ["join"]);
    return l ? { name: l.user.name, role: l.user.role } : null;
  }

  /** QR code d'accès scanné : compte actif, lien consommé. La session (longue) s'ouvre ensuite. */
  redeemJoin(token: string): UserView | null {
    const l = this.link(token, ["join"]);
    if (!l) return null;
    this.store.db.prepare("UPDATE user_tokens SET used_at = ? WHERE token_hash = ?").run(this.now(), l.row.token_hash);
    this.store.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(l.user.id);
    return this.get(l.user.id);
  }

  /** Lien de tablette : échangé une seule fois contre une session longue. */
  redeemTablet(token: string): UserView | null {
    const l = this.link(token, ["tablet"]);
    if (!l) return null;
    this.store.db.prepare("UPDATE user_tokens SET used_at = ? WHERE token_hash = ?").run(this.now(), l.row.token_hash);
    return this.get(l.user.id);
  }

  /* ---------- Connexion ---------- */

  private recent(key: string): number[] {
    const since = this.now() - RATE_WINDOW;
    const list = (this.failures.get(key) ?? []).filter((t) => t > since);
    if (list.length) this.failures.set(key, list);
    else this.failures.delete(key);
    return list;
  }

  /** Trop d'essais ratés (5 par adresse et IP, 20 par adresse, en 15 minutes) ? */
  limited(email: string, ip: string): boolean {
    const e = normEmail(email);
    return this.recent(`${e}|${ip}`).length >= RATE_MAX || this.recent(`*|${e}`).length >= RATE_MAX_EMAIL;
  }

  recordFailure(email: string, ip: string): number {
    const e = normEmail(email);
    const now = this.now();
    for (const k of [`${e}|${ip}`, `*|${e}`]) this.failures.set(k, [...this.recent(k), now]);
    return this.recent(`${e}|${ip}`).length;
  }

  login(email: string, password: string, ip: string): { ok: true; user: UserView } | { ok: false; status: number; error: string } {
    if (this.limited(email, ip)) return { ok: false, status: 429, error: "Trop d'essais. Réessaie dans un quart d'heure." };
    const u = this.byEmail(email);
    const good = verifyPassword(password, u?.password_hash ?? null);
    if (!u || !good || u.role === "tablet" || u.status !== "active") {
      const n = this.recordFailure(email, ip);
      if (n === 1 || n === RATE_MAX) {
        this.audit(n === RATE_MAX ? "Connexion bloquée 15 minutes" : "Connexion refusée", `${n === RATE_MAX ? `${RATE_MAX} essais ratés` : "Mauvais mot de passe"} pour ${email.trim().slice(0, 120)} (adresse ${ip})`, "error");
      }
      return { ok: false, status: 401, error: "Email ou mot de passe incorrect" };
    }
    const now = this.now();
    if (u.role === "guest" && ((u.valid_from !== null && now < u.valid_from) || (u.valid_to !== null && now >= u.valid_to))) {
      const fmt = (t: number | null) => (t ? new Date(t).toLocaleString("fr-FR", { timeZone: houseTz(), day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "?");
      return { ok: false, status: 403, error: `Ton accès est ouvert du ${fmt(u.valid_from)} au ${fmt(u.valid_to)}.` };
    }
    this.failures.delete(`${normEmail(email)}|${ip}`);
    this.store.db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(now, u.id);
    return { ok: true, user: this.get(u.id)! };
  }

  /** Ouvre une session : renvoie le jeton (à mettre dans le cookie) et sa durée en secondes. */
  createSession(userId: string, userAgent?: string): { token: string; maxAge: number } {
    const u = this.row(userId);
    if (!u) throw httpError(404, "Compte inconnu");
    const now = this.now();
    // Tablette, ou personne entrée par QR code (sans e-mail ni mot de passe) : session longue, sinon elle
    // perdrait l'accès au bout d'un mois sans moyen de se reconnecter seule.
    const long = u.role === "tablet" || (u.email === null && u.password_hash === null);
    let exp = now + (long ? TABLET_DAYS : SESSION_DAYS) * DAY;
    if (u.role === "guest" && u.valid_to) exp = Math.min(exp, u.valid_to);
    const token = newToken();
    this.store.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)").run(tokenHash(token), userId, now, exp, now, userAgent?.slice(0, 300) ?? null);
    if (u.role === "tablet") this.store.db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(now, userId);
    return { token, maxAge: Math.max(60, Math.floor((exp - now) / 1000)) };
  }

  endSession(token: string | undefined) {
    if (token) this.store.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash(token));
  }

  /** Ferme toutes les sessions d'un compte, sauf éventuellement celle en cours. */
  endOtherSessions(userId: string, keep: string | null) {
    this.store.db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, keep ?? "");
  }

  /** Qui fait la requête ? null = personne (connexion requise) ; error = compte qui n'a plus accès. */
  resolve(token: string | undefined): { user: Principal } | { error: string } | null {
    if (this.mode === "proxy") return { user: PROXY_ADMIN };
    if (!token || token.length > 200) return null;
    const now = this.now();
    const h = tokenHash(token);
    const s = this.store.db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").get(h) as { user_id: string; expires_at: number } | undefined;
    if (!s) return null;
    const u = this.row(s.user_id);
    const st = u ? this.statusOf(u, now) : null;
    if (s.expires_at <= now) {
      this.store.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(h);
      return st === "expired" ? { error: "Ton accès à la maison est terminé" } : null;
    }
    if (!u) return null;
    if (st === "expired") return { error: "Ton accès à la maison est terminé" };
    if (st !== "active") return null;
    if (u.role === "guest" && u.valid_from !== null && now < u.valid_from) return { error: "Ton accès à la maison n'a pas encore commencé" };
    const v = this.view(u);
    return { user: { id: u.id, name: u.name, email: u.email, role: u.role, scope: v.scope, rooms: v.rooms, bounds: v.bounds, validFrom: u.valid_from, validTo: u.valid_to, session: h } };
  }

  /** Ménage régulier : sessions échues, liens périmés, invités partis (sessions et alertes). */
  sweep() {
    const now = this.now();
    this.store.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
    this.store.db.prepare("DELETE FROM user_tokens WHERE expires_at <= ? OR used_at IS NOT NULL").run(now - DAY);
    const gone = this.store.db.prepare("SELECT id, name FROM users WHERE role = 'guest' AND status != 'revoked' AND valid_to IS NOT NULL AND valid_to <= ?").all(now) as Array<{ id: string; name: string }>;
    for (const g of gone) {
      const had = (this.store.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(g.id) as { n: number }).n;
      this.forget(g.id);
      if (had) this.audit("Accès invité terminé", `La période d'accès de ${g.name} est passée : ses connexions sont fermées`, "info");
    }
  }

  /* ---------- Journal des comptes (fil d'activité) ---------- */

  audit(title: string, why: string, status: "ok" | "error" | "info" = "info") {
    this.store.db.prepare("INSERT INTO audit_log (at, status, title, why) VALUES (?, ?, ?, ?)").run(this.now(), status, title.slice(0, 200), why.slice(0, 500));
    // Le journal reste court : les 2000 dernières lignes.
    this.store.db.prepare("DELETE FROM audit_log WHERE id <= (SELECT id FROM audit_log ORDER BY id DESC LIMIT 1 OFFSET 2000)").run();
  }
}

export const PROXY_ADMIN: Principal = Object.freeze({
  id: "proxy",
  name: "Administrateur",
  email: null,
  role: "admin" as const,
  scope: "admin" as const,
  rooms: [],
  bounds: DEFAULT_BOUNDS,
  validFrom: null,
  validTo: null,
  session: null,
}) as Principal;

/** Ce que l'interface reçoit sur le compte connecté. */
export function publicPrincipal(p: Principal) {
  return { id: p.id, name: p.name, email: p.email, role: p.role, scope: p.scope, rooms: p.rooms, bounds: p.bounds, validFrom: p.validFrom, validTo: p.validTo };
}
