# Comptes et droits

Chacun a son compte NeoHome (adresse e-mail + mot de passe). Seul l'administrateur crée les comptes : il invite, la personne reçoit un lien, choisit son mot de passe, et c'est prêt.

> Ceci concerne le mode `AUTH_MODE=builtin`. En mode `proxy` (Caddy avec mot de passe), NeoHome ne demande rien et tout le monde est administrateur, comme avant.

## Les rôles

| | Administrateur | Famille | Invité (location) | Tablette murale |
|---|---|---|---|---|
| Voir la maison, les pièces, l'historique | ✅ | ✅ | ses pièces seulement, sans historique | selon sa portée |
| Régler le chauffage d'une pièce | ✅ | ✅ | ses pièces, dans sa fourchette (17–21 °C par défaut), 3 h au plus | selon sa portée |
| Mode de la maison (Présent, Absent, Hors-gel), planning | ✅ | ✅ | ❌ | portée famille |
| Scènes et scénarios (créer, lancer) | ✅ | ✅ | ❌ | portée famille |
| Alertes sur téléphone | ✅ | ✅ | ❌ | portée famille |
| Appareils : voir | ✅ | ✅ | ❌ | portée famille |
| Appareils : ajouter, supprimer, réseau Z-Wave / Zigbee / Wi-Fi | ✅ | ❌ | ❌ | ❌ |
| Caméras | ✅ | voir | ❌ | portée famille : voir |
| Comptes, réglages, sauvegardes, clé de l'IA, e-mails | ✅ | ❌ (seulement « Mon profil ») | ❌ | ❌ |
| Fil d'activité | ✅ | ✅ | ❌ | portée famille |

Les droits sont vérifiés par le serveur à chaque demande (`src/http/policy.ts`) : l'interface cache ce qui n'est pas permis, mais ce n'est pas elle qui protège.

## Inviter quelqu'un

1. **Réglages → Comptes → Inviter**.
2. Prénom, adresse e-mail, rôle (Famille, Invité ou Administrateur).
3. NeoHome envoie un e-mail avec un lien (valable **72 heures**, **une seule fois**).
   - Si l'envoi d'e-mails n'est pas réglé, ou s'il échoue, NeoHome affiche le lien avec un bouton **Copier le lien** : envoie-le par SMS ou WhatsApp.
4. La personne ouvre le lien, choisit son mot de passe (10 caractères minimum, deux fois) : son compte est actif.

Autres boutons de la liste :

- **Renvoyer** (invitation pas encore acceptée) : nouveau lien, l'ancien ne marche plus.
- **Nouveau lien** (compte actif) : sert de « mot de passe oublié ». La personne choisit un nouveau mot de passe ; ses autres appareils sont déconnectés.
- **Modifier** : nom, rôle, et pour un invité ses dates, pièces et températures.
- **Révoquer** : la personne est déconnectée tout de suite, partout, et ne reçoit plus les alertes sur son téléphone.
- La poubelle supprime de la liste un compte révoqué ou expiré.

Il reste toujours au moins un administrateur actif.

### Envoi des e-mails

**Réglages → Envoi des e-mails** (ou variables `SMTP_URL` et `MAIL_FROM`, ce qui est réglé dans NeoHome passe devant) :

- Serveur : `smtps://maison%40gmail.com@smtp.gmail.com:465` (le `@` de l'identifiant s'écrit `%40`).
- Mot de passe : avec Gmail, un « mot de passe d'application » (compte Google → Sécurité → Validation en deux étapes → Mots de passe des applications). Il n'est jamais réaffiché.
- Expéditeur : `NeoHome <maison@gmail.com>`.
- **M'envoyer un essai** pour vérifier.

Les liens utilisent l'**adresse publique** de NeoHome : Réglages → Maison → Adresse publique (ou `PUBLIC_URL`, ex. `https://maison.exemple.fr`). Sans réglage, c'est l'adresse de la page ouverte par l'administrateur.

## Un locataire Airbnb

1. Quelques jours avant : **Inviter**, rôle **Invité**.
2. **Arrivée** et **Départ** (date et heure) : le compte ne marche qu'entre les deux, puis se ferme tout seul (connexions fermées, rien à faire).
3. Coche les **pièces** qu'il peut régler (chambres, salon…).
4. **Température mini / maxi** (17 et 21 °C par défaut).
5. Envoie-lui le lien (e-mail, ou copié dans le message Airbnb / WhatsApp).

Ce que voit l'invité : une page simple avec ses pièces en grand, la température, la consigne avec des boutons **−** et **+**, et **Confort** / **Éco**. Son réglage dure jusqu'au prochain changement du programme, **3 heures au plus**, puis le planning reprend. Il ne voit ni les autres pièces, ni les appareils, ni l'historique, ni les caméras, ni l'activité, et ne peut pas changer le mode de la maison.

Si Confort est réglé au-dessus de son maximum, l'invité obtient son maximum.

## Une tablette murale

1. **Réglages → Comptes → Ajouter une tablette**.
2. Un nom (« Tablette de l'entrée ») et ce qu'elle peut faire :
   - **comme la famille** : tout voir et piloter (mode tablette avec l'heure, les températures, le mode de la maison) ;
   - **comme un invité** : seulement les pièces cochées, dans la fourchette choisie (pratique dans un gîte).
3. NeoHome affiche **une seule fois** un lien et un QR code (valables 7 jours, un seul usage). Ouvre-le sur la tablette : elle reste connectée (jusqu'à 400 jours) et garde l'écran allumé.
4. Tablette perdue ou remplacée : **Révoquer**, ou **Nouveau lien** pour la reconnecter.

## Ce qui est enregistré

- Mots de passe : empreinte scrypt (jamais le mot de passe).
- Sessions, invitations, liens de tablette : jetons aléatoires de 32 octets, seule leur empreinte SHA-256 est gardée.
- Cookie `nh_session` : `HttpOnly`, `SameSite=Lax`, `Secure` derrière https.
- Connexion : message unique « Email ou mot de passe incorrect » ; après 5 essais ratés en 15 minutes (même adresse e-mail et même adresse IP), il faut attendre un quart d'heure.
- Le fil d'activité (filtre **Comptes**) montre les invitations, activations, changements de rôle, révocations et connexions refusées.

## Passer la production du mode proxy au mode builtin

Aujourd'hui Caddy demande un mot de passe (`basic_auth`) et NeoHome tourne en `AUTH_MODE=proxy`. Pour passer aux comptes :

1. Déployer cette version **sans rien changer d'autre** : en mode proxy tout marche comme avant.
2. Dans l'environnement de NeoHome (`.env`), mettre `AUTH_MODE=builtin`, et si tu veux `PUBLIC_URL=https://maison.exemple.fr` (et `SMTP_URL`, `MAIL_FROM`). Redémarrer NeoHome.
3. Ouvrir NeoHome : la page de connexion propose **Créer le compte administrateur** (une seule fois). Si un ancien mot de passe NeoHome existait (réglage `auth.password`), il est demandé pour prouver que c'est toi ; il ne sert plus ensuite.

   ⚠️ Tant que ce compte n'est pas créé, la première personne qui ouvre la page pourrait le créer : fais l'étape 3 **avant** de retirer `basic_auth` (Caddy protège encore la page).
4. Dans le Caddyfile, retirer `basic_auth` du site NeoHome (le bloc `@public` devient inutile) :

   ```caddy
   maison.exemple.fr {
       reverse_proxy 127.0.0.1:3081
   }
   ```

   Caddy transmet déjà `X-Forwarded-For` et `X-Forwarded-Proto`, utilisés pour la limite d'essais et le cookie `Secure`. Recharger Caddy (`caddy reload` ou `systemctl reload caddy`).
5. Te reconnecter avec ton e-mail, puis inviter la famille depuis **Réglages → Comptes**.

Retour en arrière : remettre `AUTH_MODE=proxy` et `basic_auth` ; les comptes restent en base pour plus tard.

## Pour les développeurs

- `src/auth.ts` : comptes, sessions, liens, limite d'essais, journal (`audit_log`).
- `src/http/accountsApi.ts` : routes `/api/auth/*`, `/api/me*`, `/api/users*`, `/api/tablets`, `/api/settings/mail*`, et le contrôle d'accès (`onRequest`) de toute l'API.
- `src/http/policy.ts` : listes de droits (ouvert, autorisé aux invités, interdit à la famille).
- `src/mail.ts` : envoi SMTP (nodemailer) et texte de l'invitation.
- Tests : `test/accounts.test.ts`.
