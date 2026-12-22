import nodemailer from "nodemailer";
import { houseTz } from "./tz.js";
import { z } from "zod";
import type { Store } from "./store/db.js";

/**
 * Envoi d'e-mails (invitations) par SMTP. Réglé dans NeoHome (Réglages → Envoi des e-mails)
 * ou par l'environnement (SMTP_URL, MAIL_FROM). Le mot de passe SMTP n'est jamais renvoyé à l'interface.
 *
 * Sans SMTP, ou si l'envoi échoue, l'administrateur copie le lien et l'envoie lui-même (SMS, WhatsApp…).
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailTransport {
  sendMail(m: MailMessage & { from: string }): Promise<unknown>;
}

export type TransportFactory = (url: string) => MailTransport;

const MASK = "••••••";
const SmtpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => u === "" || /^smtps?:\/\//i.test(u), "L'adresse du serveur commence par smtp:// ou smtps://");
const MailInput = z.object({ url: SmtpUrl, password: z.string().max(300).optional(), from: z.string().trim().max(200) });

interface Saved {
  url: string;
  from: string;
}

export class Mailer {
  constructor(
    private readonly store: Store,
    private readonly env: { SMTP_URL?: string; MAIL_FROM?: string } = {},
    private readonly factory: TransportFactory = (url) => nodemailer.createTransport(url) as unknown as MailTransport,
  ) {}

  private saved(): Saved {
    return this.store.setting<Saved>("mail.settings", { url: "", from: "" });
  }

  /** Réglage en vigueur : celui de NeoHome, sinon celui de l'environnement. */
  current(): { url: string; from: string; source: "settings" | "env" | "none" } {
    const s = this.saved();
    if (s.url) return { url: s.url, from: s.from || this.env.MAIL_FROM || defaultFrom(s.url), source: "settings" };
    if (this.env.SMTP_URL) return { url: this.env.SMTP_URL, from: this.env.MAIL_FROM || defaultFrom(this.env.SMTP_URL), source: "env" };
    return { url: "", from: "", source: "none" };
  }

  configured(): boolean {
    return Boolean(this.current().url);
  }

  publicSettings() {
    const c = this.current();
    let url = c.url;
    let hasPassword = false;
    try {
      if (url) {
        const u = new URL(url);
        hasPassword = Boolean(u.password);
        u.password = "";
        url = u.toString();
      }
    } catch {
      url = "";
    }
    return { url, password: hasPassword ? MASK : "", hasPassword, from: c.from, source: c.source, configured: Boolean(c.url) };
  }

  /** Enregistre le serveur ; « •••••• » ou un mot de passe vide garde celui déjà connu. */
  save(input: unknown) {
    const b = MailInput.parse(input);
    if (!b.url) {
      this.store.setSetting("mail.settings", { url: "", from: b.from });
      return this.publicSettings();
    }
    let u: URL;
    try {
      u = new URL(b.url);
    } catch {
      throw Object.assign(new Error("Adresse du serveur SMTP invalide"), { status: 400 });
    }
    if (b.password && b.password !== MASK) u.password = encodeURIComponent(b.password);
    else if (!u.password) {
      try {
        const old = new URL(this.current().url);
        if (old.host === u.host && decodeURIComponent(old.username) === decodeURIComponent(u.username)) u.password = old.password;
      } catch {
        /* pas d'ancien réglage */
      }
    }
    this.store.setSetting("mail.settings", { url: u.toString(), from: b.from });
    return this.publicSettings();
  }

  async send(m: MailMessage): Promise<void> {
    const c = this.current();
    if (!c.url) throw new Error("L'envoi d'e-mails n'est pas réglé");
    await this.factory(c.url).sendMail({ ...m, from: c.from });
  }
}

function defaultFrom(url: string): string {
  try {
    const u = new URL(url);
    const user = decodeURIComponent(u.username);
    return user.includes("@") ? `NeoHome <${user}>` : `NeoHome <neohome@${u.hostname.replace(/^smtp\./, "")}>`;
  } catch {
    return "NeoHome";
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** E-mail d'invitation (ou de nouveau mot de passe), en français simple. */
export function invitationMail(o: { to: string; name: string; site: string; link: string; reset: boolean; hours: number; guest?: { from: number | null; to: number | null }; appLink?: string }): MailMessage {
  const when = (t: number | null) => (t ? new Date(t).toLocaleString("fr-FR", { timeZone: houseTz(), weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "");
  const intro = o.reset
    ? `Voici un lien pour choisir un nouveau mot de passe pour ${o.site}.`
    : `Tu es invité(e) à utiliser NeoHome, l'application de la maison « ${o.site} ».`;
  const guest = o.guest?.from && o.guest.to ? `Ton accès sera ouvert du ${when(o.guest.from)} au ${when(o.guest.to)}.` : "";
  const text = [
    `Bonjour ${o.name},`,
    "",
    intro,
    guest,
    "",
    `Ouvre ce lien pour choisir ton mot de passe (valable ${o.hours} heure${o.hours > 1 ? "s" : ""}, une seule fois) :`,
    o.link,
    "",
    ...(o.appLink && !o.reset ? ["Sur iPhone : une fois le mot de passe choisi, ouvre cette adresse pour connecter l'appli NeoHome :", o.appLink, ""] : []),
    "Si tu n'attendais pas ce message, ignore-le simplement.",
  ]
    .filter((l, i, a) => !(l === "" && a[i - 1] === ""))
    .join("\n");
  const html = `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#1d1b19;max-width:520px">
<p>Bonjour ${esc(o.name)},</p><p>${esc(intro)}</p>${guest ? `<p>${esc(guest)}</p>` : ""}
<p><a href="${esc(o.link)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#e8590c;color:#fff;text-decoration:none;font-weight:700">Choisir mon mot de passe</a></p>
<p style="color:#6b6560;font-size:14px">Le lien est valable ${o.hours} heure${o.hours > 1 ? "s" : ""} et ne sert qu'une fois. Si le bouton ne marche pas, copie cette adresse dans le navigateur :<br>${esc(o.link)}</p>
${o.appLink && !o.reset ? `<p style="font-size:15px">📱 Sur iPhone : une fois le mot de passe choisi, <a href="${esc(o.appLink)}">ouvre ce lien</a> pour connecter l'appli NeoHome.</p>` : ""}
<p style="color:#6b6560;font-size:14px">Si tu n'attendais pas ce message, ignore-le simplement.</p></div>`;
  return { to: o.to, subject: o.reset ? `Nouveau mot de passe — ${o.site}` : `Invitation à NeoHome — ${o.site}`, text, html };
}
