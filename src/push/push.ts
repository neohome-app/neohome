import webpush from "web-push";
import { z } from "zod";
import type { Store } from "../store/db.js";
import { APNS_PREFIX, apnsEndpoint, type ApnsEnv, type ApnsService } from "./apns.js";

/**
 * Alertes directement sur le téléphone (Web Push), sans passer par n8n ni Telegram.
 *
 * Les clés VAPID sont créées une fois pour toutes et gardées dans les réglages :
 * les changer obligerait chaque téléphone à se réabonner.
 */

export const SubscriptionBody = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(10).max(500), auth: z.string().min(4).max(200) }),
  label: z.string().trim().max(80).optional(),
});
export type SubscriptionBody = z.infer<typeof SubscriptionBody>;

export interface PushAction {
  /** Identifiant renvoyé au service worker quand on touche le bouton. */
  action: string;
  title: string;
  /** Page à ouvrir pour ce bouton (sinon `url`). */
  url?: string;
}

export interface PushPayload {
  title: string;
  body: string;
  /** Page ouverte quand on touche la notification (ex. « /#/energie »). */
  url?: string;
  /** Une nouvelle alerte de même étiquette remplace la précédente au lieu de s'empiler. */
  tag?: string;
  level?: "info" | "warning" | "alert";
  actions?: PushAction[];
}

export interface PushSubscriptionRow {
  endpoint: string;
  label: string | null;
  userAgent: string | null;
  createdAt: number;
  lastOkAt: number | null;
  lastError: string | null;
}

/** Ce que NeoHome utilise de la bibliothèque `web-push` (remplaçable dans les tests). */
export interface PushSender {
  generateVAPIDKeys(): { publicKey: string; privateKey: string };
  sendNotification(
    sub: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL?: number; urgency?: "very-low" | "low" | "normal" | "high"; topic?: string },
  ): Promise<{ statusCode: number }>;
}

export interface PushResult {
  sent: number;
  failed: number;
  /** Abonnements supprimés : le téléphone s'est désabonné (404/410). */
  pruned: number;
  errors: string[];
}

export class PushService {
  constructor(
    private readonly store: Store,
    private readonly sender: PushSender = webpush as unknown as PushSender,
    /** Contact exigé par les services de push (Apple refuse les adresses en « localhost »). */
    private readonly subject = "https://neohome.fr",
    private readonly now: () => number = () => Date.now(),
    /** Notifications de l'appli iPhone (APNs), si réglées. */
    public apns?: ApnsService,
  ) {}

  /** Appli iPhone : enregistre (ou rafraîchit) le jeton du téléphone. */
  subscribeApns(token: string, env: ApnsEnv, label?: string, userId?: string | null): PushSubscriptionRow {
    return this.subscribe({ endpoint: apnsEndpoint(token, env), keys: { p256dh: "apns-token-0", auth: "apns" }, label: label ?? "iPhone (appli)" }, "NeoHome iOS", userId);
  }

  /** Clés VAPID : générées au premier appel puis conservées. */
  keys(): { publicKey: string; privateKey: string } {
    let k = this.store.setting<{ publicKey: string; privateKey: string } | null>("push.vapid", null);
    if (!k?.publicKey || !k.privateKey) {
      k = this.sender.generateVAPIDKeys();
      this.store.setSetting("push.vapid", k);
    }
    return k;
  }

  publicKey(): string {
    return this.keys().publicKey;
  }

  subscribe(sub: { endpoint: string; keys: { p256dh: string; auth: string }; label?: string }, userAgent?: string, userId?: string | null): PushSubscriptionRow {
    this.store.db
      .prepare(
        `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, user_agent, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
           label = COALESCE(excluded.label, push_subscriptions.label), user_agent = excluded.user_agent, last_error = NULL,
           user_id = excluded.user_id`,
      )
      .run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, sub.label ?? labelFor(userAgent), userAgent?.slice(0, 300) ?? null, this.now(), userId ?? null);
    return this.list().find((s) => s.endpoint === sub.endpoint)!;
  }

  unsubscribe(endpoint: string): boolean {
    return this.store.db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint).changes > 0;
  }

  list(): PushSubscriptionRow[] {
    const rows = this.store.db.prepare("SELECT * FROM push_subscriptions ORDER BY created_at").all() as Array<{
      endpoint: string; label: string | null; user_agent: string | null; created_at: number; last_ok_at: number | null; last_error: string | null;
    }>;
    return rows.map((r) => ({ endpoint: r.endpoint, label: r.label, userAgent: r.user_agent, createdAt: r.created_at, lastOkAt: r.last_ok_at, lastError: r.last_error }));
  }

  count(): number {
    return (this.store.db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get() as { n: number }).n;
  }

  /** Envoie à tous les abonnés (ou à un seul). Les abonnements morts (404/410) sont supprimés. */
  async send(p: PushPayload, only?: string): Promise<PushResult> {
    const subs = this.store.db
      .prepare(`SELECT endpoint, p256dh, auth FROM push_subscriptions${only ? " WHERE endpoint = ?" : ""}`)
      .all(...(only ? [only] : [])) as Array<{ endpoint: string; p256dh: string; auth: string }>;
    const res: PushResult = { sent: 0, failed: 0, pruned: 0, errors: [] };
    if (!subs.length) return res;
    const keys = this.keys();
    const body = JSON.stringify(p);
    const options = {
      vapidDetails: { subject: this.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
      TTL: 24 * 3600,
      urgency: (p.level === "alert" ? "high" : "normal") as "high" | "normal",
    };
    await Promise.all(
      subs.map(async (s) => {
        if (s.endpoint.startsWith(APNS_PREFIX)) {
          if (!this.apns) return;
          try {
            const r = await this.apns.send(s.endpoint, p);
            if (r.ok) {
              res.sent++;
              this.store.db.prepare("UPDATE push_subscriptions SET last_ok_at = ?, last_error = NULL WHERE endpoint = ?").run(this.now(), s.endpoint);
            } else if (r.gone) {
              this.unsubscribe(s.endpoint);
              res.pruned++;
            } else {
              res.failed++;
              res.errors.push(r.error ?? "erreur");
              this.store.db.prepare("UPDATE push_subscriptions SET last_error = ? WHERE endpoint = ?").run((r.error ?? "erreur").slice(0, 300), s.endpoint);
            }
          } catch (err) {
            res.failed++;
            res.errors.push((err as Error).message);
          }
          return;
        }
        try {
          await this.sender.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, options);
          res.sent++;
          this.store.db.prepare("UPDATE push_subscriptions SET last_ok_at = ?, last_error = NULL WHERE endpoint = ?").run(this.now(), s.endpoint);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            this.unsubscribe(s.endpoint);
            res.pruned++;
            return;
          }
          res.failed++;
          const msg = status ? `erreur ${status}` : (err as Error).message;
          res.errors.push(msg);
          this.store.db.prepare("UPDATE push_subscriptions SET last_error = ? WHERE endpoint = ?").run(msg.slice(0, 300), s.endpoint);
        }
      }),
    );
    return res;
  }
}

/** Nom lisible d'un appareil d'après son navigateur (« iPhone », « Android », « Mac »…). */
export function labelFor(ua?: string): string | null {
  if (!ua) return null;
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Téléphone Android";
  if (/Macintosh|Mac OS X/i.test(ua)) return "Mac";
  if (/Windows/i.test(ua)) return "PC Windows";
  if (/Linux/i.test(ua)) return "Ordinateur Linux";
  return null;
}

/** Page à ouvrir pour une alerte, d'après sa source. */
export function urlForSource(source: string): string {
  if (source === "chaudiere" || source === "fioul") return "/#/energie";
  if (source === "sante") return "/#/sante";
  return "/#/alertes";
}
