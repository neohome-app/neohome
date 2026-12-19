import type { Store } from "../store/db.js";
import { urlForSource, type PushResult } from "../push/push.js";
import type { Notification } from "./engine.js";

export interface NotifySettings {
  /** Adresse d'un webhook (workflow n8n…) qui reçoit chaque alerte en JSON. */
  webhookUrl?: string;
}

/** Envoi vers les téléphones abonnés (Web Push). */
export interface PushChannel {
  send(p: { title: string; body: string; url?: string; tag?: string; level?: Notification["level"]; actions?: Notification["actions"] }): Promise<PushResult>;
  count(): number;
}

export interface SendResult {
  /** Arrivée quelque part hors de NeoHome (webhook ou au moins un téléphone). */
  delivered: boolean;
  error?: string;
  webhook?: { delivered: boolean; error?: string };
  push?: { sent: number; failed: number; pruned: number };
}

/**
 * Alertes : gardées dans NeoHome (cloche de l'interface), envoyées en notification
 * sur les téléphones abonnés et, si un webhook est réglé, au workflow (n8n → Telegram, e-mail…).
 */
export class Notifier {
  constructor(
    private readonly store: Store,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly push?: PushChannel,
  ) {}

  list(): Notification[] {
    return this.store.extra<Notification[]>("notifications")?.value ?? [];
  }

  settings(): NotifySettings {
    return this.store.setting<NotifySettings>("notify", {});
  }

  /** Range une alerte dans la liste, sans l'envoyer (déjà partie par un autre chemin). */
  remember(n: Notification): void {
    this.store.setExtra("notifications", [n, ...this.list()].slice(0, 100), n.at);
  }

  async send(n: Notification): Promise<SendResult> {
    this.remember(n);
    const [webhook, push] = await Promise.all([this.webhook(n), this.toPhones(n)]);
    const out: SendResult = { delivered: Boolean(webhook?.delivered || (push && push.sent > 0)) };
    if (webhook) out.webhook = webhook;
    if (push) out.push = { sent: push.sent, failed: push.failed, pruned: push.pruned };
    const errors = [webhook?.error, push?.errors.length ? `téléphones : ${push.errors[0]}` : undefined].filter(Boolean);
    if (errors.length) out.error = errors.join(" ; ");
    this.noteDelivery(n, { subscribed: this.push?.count() ?? 0, phones: push?.sent ?? 0, failed: push?.failed ?? 0, ...(webhook ? { webhook: webhook.delivered } : {}) });
    return out;
  }

  /** Note sur l'alerte rangée où elle est partie : « est-ce que mon téléphone l'a reçue ? » a une réponse. */
  private noteDelivery(n: Notification, delivery: NonNullable<Notification["delivery"]>): void {
    const list = this.list();
    const i = list.findIndex((x) => x.at === n.at && x.title === n.title && x.source === n.source);
    if (i < 0) return;
    list[i] = { ...list[i]!, delivery };
    this.store.setExtra("notifications", list, list[0]!.at);
  }

  private async webhook(n: Notification): Promise<{ delivered: boolean; error?: string } | null> {
    const url = this.settings().webhookUrl;
    if (!url) return null;
    try {
      const res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...n, home: this.store.setting("site.name", "NeoHome") }),
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok ? { delivered: true } : { delivered: false, error: `webhook : erreur ${res.status}` };
    } catch (err) {
      return { delivered: false, error: (err as Error).message };
    }
  }

  private async toPhones(n: Notification): Promise<PushResult | null> {
    if (!this.push || this.push.count() === 0) return null;
    try {
      return await this.push.send({
        title: n.title,
        body: n.message,
        url: n.url ?? urlForSource(n.source),
        tag: `${n.source}:${n.title}`,
        level: n.level,
        actions: n.actions,
      });
    } catch (err) {
      return { sent: 0, failed: 1, pruned: 0, errors: [(err as Error).message] };
    }
  }

  /** Vide la liste des alertes ; renvoie le nombre effacé. */
  clear(): number {
    const n = this.list().length;
    this.store.setExtra("notifications", [], Date.now());
    return n;
  }

  markAllRead() {
    const all = this.list().map((n) => ({ ...n, read: true }));
    this.store.setExtra("notifications", all, Date.now());
  }
}
