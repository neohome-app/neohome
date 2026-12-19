/**
 * Jeton d'accès pour un agent (Nova, un script…) : un compte « tablette » à portée « famille »
 * (pilote la maison, mais pas les comptes, le réseau ni les réglages), et une session de 400 jours.
 *
 * À lancer SUR le Pi, dans le conteneur ; le jeton ne s'affiche que là, une seule fois :
 *   docker compose exec -T neohome node dist/tools/agent-token.js Nova > ~/.config/neohome/token
 *
 * Il s'utilise en en-tête « Authorization: Bearer <jeton> ». Pour le retirer : Réglages › Comptes,
 * la tablette du même nom › Révoquer.
 */
import { Auth } from "../auth.js";
import { loadConfig } from "../config.js";
import { Store } from "../store/db.js";

const name = (process.argv[2] ?? "").trim();
if (!name) {
  console.error("Usage : node dist/tools/agent-token.js <nom de l'agent>");
  process.exit(1);
}
const config = loadConfig();
const store = new Store(config.DB_PATH);
const auth = new Auth(store, "builtin");
const existing = auth.list().find((u) => u.role === "tablet" && u.name === name && u.status === "active");
const user = existing ?? auth.createTablet({ name, scope: "member" });
const { token } = auth.createSession(user.id, `agent ${name}`);
process.stdout.write(`${token}\n`);
console.error(`Jeton créé pour « ${name} » (portée famille, 400 jours). Révocable dans Réglages › Comptes.`);
