import type { Principal } from "../auth.js";

/**
 * Qui a droit à quoi, route par route. Contrôlé sur le serveur à chaque requête :
 * l'interface cache aussi ce qui n'est pas permis, mais ne sert jamais de protection.
 *
 *  - admin  : tout ;
 *  - member : tout sauf la liste MEMBER_DENY (comptes, réglages, réseau, sauvegardes, clé IA…) ;
 *  - guest  : seulement la liste GUEST_ALLOW (refus par défaut), et seulement ses pièces.
 *
 * Les règles portent sur le motif de la route Fastify (ex. « /api/heating/rooms/:room/override »).
 */

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
interface Rule {
  methods: Method[] | "*";
  url: RegExp;
  /** La pièce de l'adresse (:room) doit faire partie des pièces du compte. */
  ownRoom?: boolean;
  /** Pas pour les tablettes (ex. changer de mot de passe). */
  people?: boolean;
}

const rule = (methods: Method[] | "*", url: RegExp, extra: Partial<Rule> = {}): Rule => ({ methods, url, ...extra });

/** Ouvert sans connexion. */
export const PUBLIC: Rule[] = [
  rule(["GET"], /^\/api\/auth$/),
  // Le nom du fichier d'interface servi (déjà écrit dans la page d'accueil, donc rien de secret) : une page
  // restée ouverte pendant une mise à jour s'y compare et se recharge, écran de connexion compris.
  rule(["GET"], /^\/api\/ui$/),
  rule(["POST"], /^\/api\/auth\/(login|logout|first-admin|tablet|forgot)$/),
  rule(["GET", "POST"], /^\/api\/auth\/invitation$/),
  rule(["GET", "POST"], /^\/api\/auth\/join$/),
  rule("*", /^\/api\/setup(\/.*)?$/),
];

/** Invités et tablettes « invité » : rien d'autre. */
export const GUEST_ALLOW: Rule[] = [
  rule(["GET"], /^\/api\/me$/),
  rule(["GET", "PUT"], /^\/api\/me\/appearance$/),
  rule(["GET"], /^\/api\/app-link$/, { people: true }),
  rule(["PUT"], /^\/api\/me$/, { people: true }),
  rule(["POST"], /^\/api\/me\/password$/, { people: true }),
  rule(["POST"], /^\/api\/me\/email$/, { people: true }),
  rule(["GET"], /^\/api\/home$/),
  rule(["POST", "DELETE"], /^\/api\/heating\/rooms\/:room\/override$/, { ownRoom: true }),
];

/** Famille et tablettes « famille » : tout sauf ceci. */
export const MEMBER_DENY: Rule[] = [
  // Ouvrir ou fermer l'accès à distance : administrateur seulement.
  rule("*", /^\/api\/remote(\/|$)/),
  // L'abonnement de la maison (paiement, factures) : administrateur seulement.
  rule("*", /^\/api\/abonnement(\/|$)/),
  // Le mot de passe du flux vidéo d'une caméra se règle par un administrateur.
  rule(["POST", "DELETE"], /^\/api\/devices\/:id\/camera\/stream(\/(rescan|options))?$/),
  // L'amplitude du glissement sur l'image est un réglage de la caméra.
  rule(["POST"], /^\/api\/devices\/:id\/camera\/drag$/),
  rule("*", /^\/api\/users(\/|$)/),
  rule("*", /^\/api\/tablets(\/|$)/),
  rule("*", /^\/api\/settings(\/|$)/),
  rule("*", /^\/api\/backup(\/|$)/),
  rule("*", /^\/api\/zwave\//),
  // Relier la chaudière et lire ses adresses brutes : administrateur. Son état se lit, et ses consignes se
  // règlent, par toute la famille (comme le chauffage des pièces).
  rule(["PUT"], /^\/api\/viessmann$/),
  rule(["POST"], /^\/api\/viessmann\/read$/),
  rule("*", /^\/api\/zigbee(\/|$)/),
  rule("*", /^\/api\/matter(\/|$)/),
  rule("*", /^\/api\/wifi(\/|$)/),
  rule("*", /^\/api\/add(\/|$)/),
  rule(["PUT"], /^\/api\/boiler\/aquastat$/),
  rule("*", /^\/api\/nodes\//),
  rule("*", /^\/api\/debug\//),
  rule("*", /^\/api\/maintenance$/),
  rule("*", /^\/api\/events$/),
  rule("*", /^\/api\/assistant\/llm(\/|$)/),
  rule("*", /^\/api\/push\/apns\/settings$/),
  rule("*", /^\/api\/registry\//),
  rule(["PUT"], /^\/api\/heating\/relief$/),
  rule(["POST"], /^\/api\/devices$/),
  rule(["PATCH", "DELETE"], /^\/api\/devices\/:id$/),
  rule(["PATCH"], /^\/api\/devices\/:id\/entities\/:key$/),
  rule(["POST"], /^\/api\/devices\/:id\/entities\/:key\/value$/),
  rule(["POST"], /^\/api\/rooms$/),
  rule(["PATCH", "DELETE"], /^\/api\/rooms\/:id$/),
  rule(["POST"], /^\/api\/floors$/),
  rule(["PATCH", "DELETE"], /^\/api\/floors\/:name$/),
  rule(["PUT"], /^\/api\/layout$/),
  rule(["POST"], /^\/api\/cameras$/),
  rule(["DELETE"], /^\/api\/cameras\/:id$/),
  rule(["PUT", "DELETE"], /^\/api\/linky\/config$/),
  rule(["PUT"], /^\/api\/tariffs\/settings$/),
  rule(["PUT"], /^\/api\/ev\/settings$/),
];

/** Les tablettes ne changent ni de nom ni de mot de passe. */
const TABLET_DENY: Rule[] = [rule(["PUT"], /^\/api\/me$/), rule(["PUT"], /^\/api\/me\/houses$/), rule(["POST"], /^\/api\/me\/password$/), rule(["POST"], /^\/api\/me\/email$/)];

const norm = (m: string): Method => (m === "HEAD" ? "GET" : (m.toUpperCase() as Method));
const matches = (r: Rule, method: string, url: string) => (r.methods === "*" || r.methods.includes(norm(method))) && r.url.test(url);

export function isPublic(method: string, url: string): boolean {
  return PUBLIC.some((r) => matches(r, method, url));
}

export type Verdict = { ok: true } | { ok: false; error: string };
const NO: Verdict = { ok: false, error: "Ton compte n'a pas accès à cette partie de NeoHome" };

/**
 * @param url motif de la route (`req.routeOptions.url`), ou le chemin si aucune route ne correspond.
 * @param params paramètres de l'adresse (`req.params`).
 */
export function authorize(p: Principal, method: string, url: string, params: Record<string, string | undefined> = {}): Verdict {
  if (p.role === "tablet" && TABLET_DENY.some((r) => matches(r, method, url))) return NO;
  if (p.scope === "admin") return { ok: true };
  if (p.scope === "member") return MEMBER_DENY.some((r) => matches(r, method, url)) ? NO : { ok: true };
  const r = GUEST_ALLOW.find((x) => matches(x, method, url));
  if (!r) return NO;
  if (r.people && p.role === "tablet") return NO;
  if (r.ownRoom && !(params.room && p.rooms.includes(params.room))) return { ok: false, error: "Cette pièce ne fait pas partie de ton accès" };
  return { ok: true };
}
