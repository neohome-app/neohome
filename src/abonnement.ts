import type { Store } from "./store/db.js";

/**
 * Abonnement NeoHome « Confort », vu depuis la maison.
 *
 * Tout ce qui tourne ici (chauffage, hors-gel, scénarios, appareils, appli sur le réseau de la maison)
 * reste gratuit et ne dépend jamais de ce module. L'abonnement couvre les services de Neovation
 * (notifications hors de la maison, accès à distance, sauvegardes hors de la maison). L'IA n'en fait pas partie :
 * l'utilisateur branche la sienne avec son propre compte.
 * Ici, on ne fait que :
 *   - inscrire la maison au service d'abonnement (une fois, sans compte ni mot de passe) ;
 *     tant que personne n'a ouvert Réglages → Abonnement, seul le numéro de version part (décision A5 du 14/12) :
 *     Neovation sait combien d'installations tournent, rien sur la maison ;
 *   - lire son état (actif, essai, impayé…) pour l'afficher dans Réglages ;
 *   - ouvrir la page du site pour s'abonner, ou la page client Stripe pour tout changer.
 * Si le service ne répond pas, rien ne s'arrête : l'état garde sa dernière valeur connue.
 */

export type Statut = "aucun" | "actif" | "essai" | "impaye" | "suspendu" | "termine" | "en_attente" | "pause";
export interface Droits {
  distance: boolean;
  notifications: boolean;
  sauvegardes: boolean;
}
export interface AbonnementEtat {
  /** Un service d'abonnement est prévu sur cette installation. */
  disponible: boolean;
  /** Bêta : tout est inclus pour tout le monde. */
  beta: boolean;
  /** Les abonnements sont ouverts à la vente. */
  vente: boolean;
  /** Confort est offert à cette maison (réglé sur le service : OFFERTES). */
  offert?: boolean;
  statut: Statut;
  formule: "mois" | "an" | null;
  /** Fin de la période payée (ms). */
  jusqua: number | null;
  /** Résiliation demandée : l'abonnement s'arrête à la fin de la période. */
  finPrevue: boolean;
  /** E-mail de facturation, masqué (c•••@exemple.fr). */
  email: string | null;
  droits: Droits;
  erreur: string | null;
  majLe: number | null;
}

export interface AbonnementOptions {
  store: Store;
  /** Adresse du service (https://neohome.fr/api/abonnement), vide pour ne rien proposer. */
  url: string;
  houseName: () => string;
  version: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: { warn: (m: string) => void };
  /** Appelé quand la maison passe à « actif » ou « essai » : on y allume l'accès à distance. */
  onActif?: () => Promise<void> | void;
}

const MAISON = "abonnement.maison";
const ETAT = "abonnement.etat";
/** Adresses e-mail déjà vues par le service, et où elles en sont (confirmée ou non). */
const ADRESSES = "abonnement.adresses";
/** Une facture de la maison (liste de Réglages → Abonnement). */
export interface FactureResume {
  /** « avoir » : remboursement (rétractation…), montants positifs, relié à sa facture par `origine`. */
  type?: "facture" | "avoir";
  origine?: { numero: string | null; emiseLe: number; url: string } | null;
  numero: string | null;
  emiseLe: number;
  ttc: number;
  tva: number;
  devise: string;
  rembourse: number;
  debut: number | null;
  fin: number | null;
  url: string;
}
export type AdresseStatut = "confirme" | "attente" | "aucun";
/** Réglages → Abonnement a été ouvert : la maison peut donner son nom et ses identifiants de relais. */
const OUVERT = "abonnement.ouvert";
const TOUT: Droits = { distance: true, notifications: true, sauvegardes: true };

type Creds = { url: string; id: string; secret: string };
class ServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class Abonnement {
  private timer: ReturnType<typeof setInterval> | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;
  private registering: Promise<Creds> | null = null;

  constructor(private readonly o: AbonnementOptions) {}

  private get base() {
    return this.o.url.replace(/\/+$/, "");
  }
  private get now() {
    return (this.o.now ?? Date.now)();
  }

  /**
   * La maison s'est fait connaître : rubrique Abonnement ouverte, ou un abonnement existe déjà.
   * Avant ça, le service ne reçoit que le numéro de version.
   */
  private get connue(): boolean {
    return this.o.store.setting<boolean>(OUVERT, false) === true || this.etat().statut !== "aucun";
  }

  /** L'administrateur ouvre la rubrique Abonnement. Renvoie true la première fois. */
  ouvrir(): boolean {
    if (this.o.store.setting<boolean>(OUVERT, false) === true) return false;
    this.o.store.setSetting(OUVERT, true);
    return true;
  }

  /** Dernier état connu (sans appel réseau). */
  etat(): AbonnementEtat {
    const saved = this.o.store.setting<(Partial<AbonnementEtat> & { url?: string }) | null>(ETAT, null);
    const base: AbonnementEtat = { disponible: Boolean(this.base), beta: true, vente: false, statut: "aucun", formule: null, jusqua: null, finPrevue: false, email: null, droits: TOUT, erreur: null, majLe: null };
    if (!saved || saved.url !== this.base) return base;
    const { url: _u, ...rest } = saved;
    return { ...base, ...rest, disponible: Boolean(this.base) };
  }

  private async call<T>(method: string, path: string, body: unknown, creds?: Creds): Promise<T> {
    let r: Response;
    try {
      r = await (this.o.fetch ?? fetch)(`${this.base}${path}`, {
        method,
        headers: { "content-type": "application/json", ...(creds ? { authorization: `Bearer ${creds.id}.${creds.secret}` } : {}) },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new ServiceError(`Le service d'abonnement ne répond pas (${(e as Error).message})`, 502);
    }
    const j = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!r.ok) throw new ServiceError(j?.error ?? `Le service d'abonnement refuse (${r.status})`, r.status);
    return j as T;
  }

  private async creds(force = false): Promise<Creds> {
    const saved = this.o.store.setting<Creds | null>(MAISON, null);
    if (saved && saved.url === this.base && !force) return saved;
    this.registering ??= this.call<{ id: string; secret: string }>("POST", "/v1/maisons", this.connue ? { nom: this.o.houseName(), version: this.o.version } : { version: this.o.version })
      .then((b) => {
        const c = { url: this.base, id: b.id, secret: b.secret };
        this.o.store.setSetting(MAISON, c);
        return c;
      })
      .finally(() => (this.registering = null));
    return this.registering;
  }

  /** Appel authentifié ; si le service a oublié la maison, elle se réinscrit une fois. */
  private async authed<T>(path: string, body: unknown): Promise<T> {
    try {
      try {
        return await this.call<T>("POST", path, body, await this.creds());
      } catch (e) {
        if ((e as ServiceError).status !== 401) throw e;
        return await this.call<T>("POST", path, body, await this.creds(true));
      }
    } catch (e) {
      // 401/403 du service ne veulent pas dire « reconnecte-toi à NeoHome » : on ne les renvoie pas tels quels.
      const st = (e as ServiceError).status;
      throw st === 401 || st === 403 ? new ServiceError((e as Error).message, st === 401 ? 502 : 409) : e;
    }
  }

  /** Relit l'état auprès du service et le garde. */
  async rafraichir(): Promise<AbonnementEtat> {
    if (!this.base) return this.etat();
    const avant = this.etat().statut;
    // Rubrique jamais ouverte et pas d'abonnement : seulement la version (A5).
    const corps = this.connue
      ? {
          nom: this.o.houseName(),
          version: this.o.version,
          relais: this.o.store.setting<{ id?: string } | null>("remote.access", null)?.id,
          push: this.o.store.setting<{ install?: string } | null>("push.relay", null)?.install,
        }
      : { version: this.o.version };
    try {
      const r = await this.authed<Omit<AbonnementEtat, "disponible" | "erreur" | "majLe">>("/v1/etat", corps);
      this.o.store.setSetting(ETAT, { ...r, url: this.base, erreur: null, majLe: this.now });
      // Tout juste payé (ou essai commencé) : on allume ce qui est payé, sans rien demander au client.
      if ((r.statut === "actif" || r.statut === "essai") && !["actif", "essai", "impaye"].includes(avant)) {
        try {
          await this.o.onActif?.();
        } catch (e) {
          this.o.log?.warn(`Abonnement : mise en route impossible (${(e as Error).message})`);
        }
      }
    } catch (e) {
      this.o.log?.warn(`Abonnement : ${(e as Error).message}`);
      this.o.store.setSetting(ETAT, { ...this.etat(), url: this.base, erreur: (e as Error).message });
    }
    return this.etat();
  }

  /**
   * Inscription facultative à l'aide au démarrage et aux nouveautés (case cochée au premier démarrage).
   * Le service écrit un e-mail de confirmation ; rien d'autre n'est envoyé tant que la personne n'a pas cliqué.
   * La demande est signée par la maison (identifiant anonyme et secret du service d'abonnement), pour
   * qu'un robot ne puisse pas la faire à sa place ; l'adresse n'est pas rattachée à la maison.
   */
  async inscrire(email: string, langue = "fr"): Promise<{ statut: string }> {
    if (!this.base) throw new ServiceError("Aucun service d'abonnement n'est prévu sur cette installation", 409);
    const b = await this.authed<{ statut?: string }>("/v1/inscription", { email, langue });
    return { statut: b.statut ?? "envoye" };
  }

  /** Lien vers la page du site pour s'abonner (valable 24 h). */
  /**
   * Mot de passe oublié sans envoi d'e-mails réglé dans la maison : le service l'envoie, seulement vers une
   * adresse déjà confirmée (inscription), avec le lien de cette maison. Rend « envoye » ou « non-confirmee ».
   */
  async motDePasse(o: { to: string; lien: string; nom: string; maison: string; langue: string }): Promise<"envoye" | "non-confirmee"> {
    if (!this.base) throw new ServiceError("Aucun service d'abonnement n'est prévu sur cette installation", 409);
    try {
      await this.authed("/v1/courriel/mot-de-passe", o);
      return "envoye";
    } catch (e) {
      if ((e as ServiceError).status === 409 && /confirm/i.test((e as Error).message)) return "non-confirmee";
      throw e;
    }
  }

  /**
   * L'adresse e-mail de l'administrateur est-elle confirmée ? (obligatoire avant l'accès à distance et
   * l'abonnement). Avec `envoyer`, le service écrit l'e-mail de confirmation. Gardé ici, pour ne pas
   * redemander à chaque page : « confirme » ne change plus, le reste est relu au bout d'une minute.
   */
  async adresse(email: string, langue = "fr", envoyer = false): Promise<AdresseStatut> {
    if (!this.base) return "confirme";
    const e = email.trim().toLowerCase();
    const cache = this.o.store.setting<Record<string, { statut: AdresseStatut; majLe: number }>>(ADRESSES, {});
    const c = cache[e];
    if (!envoyer && c && (c.statut === "confirme" || this.now - c.majLe < 60e3)) return c.statut;
    const r = await this.authed<{ statut: AdresseStatut }>("/v1/adresse", { email: e, langue, envoyer });
    this.o.store.setSetting(ADRESSES, { ...cache, [e]: { statut: r.statut, majLe: this.now } });
    return r.statut;
  }

  async lien(langue = "fr"): Promise<{ url: string; expire: number }> {
    if (!this.base) throw new ServiceError("Aucun service d'abonnement n'est prévu sur cette installation", 409);
    // La page de paiement montre le nom de la maison : on le donne avant, si ce n'est pas déjà fait.
    if (this.ouvrir()) await this.rafraichir();
    return this.authed("/v1/lien", { langue });
  }

  /**
   * Factures de la maison, telles que NeoHome les garde (copie de chaque facture Stripe, avec la TVA et les
   * mentions obligatoires) ; chacune a sa page sur neohome.fr, aux couleurs du site, imprimable en PDF.
   */
  async factures(langue = "fr"): Promise<{ factures: FactureResume[] }> {
    if (!this.base) return { factures: [] };
    return this.authed("/v1/factures", { langue });
  }

  /** Page client Stripe (carte, factures, formule, résiliation), qui ramène à `retour`. */
  async portail(retour?: string, langue = "fr"): Promise<{ url: string }> {
    if (!this.base) throw new ServiceError("Aucun service d'abonnement n'est prévu sur cette installation", 409);
    return this.authed("/v1/portail", { retour, langue });
  }

  /**
   * Quelque chose a changé ici (accès à distance allumé, inscription aux notifications) : on prévient
   * le service d'abonnement quelques secondes plus tard, pour que les relais reconnaissent la maison.
   */
  signaler(delayMs = 3_000) {
    if (!this.base || !this.connue) return;
    if (this.soon) clearTimeout(this.soon);
    this.soon = setTimeout(() => {
      this.soon = null;
      void this.rafraichir();
    }, delayMs);
    this.soon.unref?.();
  }

  /** Relit l'état au démarrage puis toutes les 6 heures. */
  start(everyMs = 6 * 3600e3) {
    if (!this.base) return;
    void this.rafraichir();
    this.timer = setInterval(() => void this.rafraichir(), everyMs);
    this.timer.unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
    this.timer = this.soon = null;
  }
}
