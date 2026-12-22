/**
 * Secours quand l'administrateur a perdu son mot de passe et que la maison ne peut pas lui envoyer d'e-mail :
 * un lien à usage unique, valable une heure, pour choisir un nouveau mot de passe. Rien d'autre ne change
 * (ni le compte, ni les autres comptes, ni la maison).
 *
 * Lancé par `sudo neohome-setup --reset-admin` (paquet Debian), ou dans le conteneur Docker :
 *   docker compose exec neohome node dist/tools/reset-admin.js [e-mail de l'administrateur] [adresse de la maison]
 *
 * Le lien ne s'affiche que là, sur la machine : il faut y avoir accès (sudo), comme pour tout le reste.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Auth, FORGOT_HOURS, type UserView } from "../auth.js";
import { loadConfig } from "../config.js";
import { Store } from "../store/db.js";

/** L'administrateur visé : celui de l'adresse donnée, sinon le seul (ou le premier) administrateur actif. */
export function pickAdmin(users: UserView[], email?: string): UserView | null {
  const admins = users.filter((u) => u.role === "admin" && u.status !== "revoked");
  if (email) return admins.find((u) => (u.email ?? "").toLowerCase() === email.trim().toLowerCase()) ?? null;
  return admins.find((u) => u.status === "active") ?? admins[0] ?? null;
}

export function resetLink(auth: Auth, base: string, email?: string): { user: UserView; link: string; expiresAt: number } | null {
  const user = pickAdmin(auth.list(), email);
  if (!user) return null;
  const { token, expiresAt } = auth.issueLink(user.id, "reset", FORGOT_HOURS * 3600e3);
  return { user, link: `${base.replace(/\/+$/, "")}/#/invitation?jeton=${token}`, expiresAt };
}

function main() {
  const [email, base] = process.argv.slice(2).filter((a) => a !== "--");
  const config = loadConfig();
  const store = new Store(config.DB_PATH);
  const auth = new Auth(store, "builtin");
  const r = resetLink(auth, base || `http://neohome.local:${config.HTTP_PORT ?? 8080}`, email || undefined);
  if (!r) {
    console.error(email ? `Aucun administrateur avec l'adresse ${email}.` : "Aucun compte administrateur : ouvre NeoHome, il te proposera d'en créer un.");
    process.exit(1);
  }
  process.stdout.write(`${r.link}\n`);
  console.error(`Lien pour ${r.user.name}${r.user.email ? ` (${r.user.email})` : ""} : valable ${FORGOT_HOURS} heure, une seule fois.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
