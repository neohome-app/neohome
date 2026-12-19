# Mise à jour de NeoHome en un clic (avec retour arrière)

Un client ne tapera jamais `apt`. Dans **Réglages → Système**, NeoHome affiche :

- la **version installée** et la **dernière publiée** sur son rayon (lecture seule, sans aucun droit) ;
- un bouton **« Mettre à jour »** qui met à jour le paquet et **revient à la version précédente**
  si le nouveau NeoHome ne démarre pas.

## Activer le bouton (une fois, sur la machine)

Tout est livré dans le paquet, mais **inerte** : rien n'est activé tant que l'administrateur de la
machine ne l'a pas demandé.

```sh
sudo neohome-setup --maj       # active le bouton
sudo neohome-setup --no-maj    # le désactive : les mises à jour se font de nouveau par apt
```

Tant que ce n'est pas fait, l'appli affiche la commande à taper à la place du bouton.

## Comment ça marche

| Pièce | Rôle |
| --- | --- |
| `src/update.ts` + `GET /api/update` | Compare la version installée à celle du rayon (index apt, sans droits). Lecture seule. |
| `POST /api/update` (administrateur) | Dépose une **demande** : le fichier `/var/lib/neohome/update-request`. Rien d'autre. |
| `neohome-update.path` | systemd surveille ce fichier. Dès qu'il change, il lance le service ci-dessous. |
| `neohome-update.service` (oneshot, root) | Tourne **hors** du service NeoHome, donc survit à son redémarrage. |
| `/opt/neohome/bin/neohome-update` | Met à jour le paquet, attend que `/health` réponde, **sinon réinstalle la version de départ**. |
| `/var/lib/neohome-update/status.json` | Avancement (`updating` → `checking` → `ok` / `rolledback` / `failed`), lu par l'appli. |

### Pourquoi pas `sudo`

Le service NeoHome tourne avec `NoNewPrivileges=true` : il ne peut **pas** devenir root, même avec une
règle sudo. C'est voulu, et on ne l'affaiblit pas. Une première version passait par sudo : elle n'aurait
rien fait.

### Ce que NeoHome peut, et ne peut pas

- NeoHome (utilisateur `neohome`) peut **seulement** écrire sa demande. Le script ne lit pas ce fichier
  et n'accepte aucun paramètre : la seule chose déclenchée est « mets NeoHome à jour depuis le dépôt
  apt déjà configuré ».
- Le script root n'écrit **que** dans `/var/lib/neohome-update`, un dossier à lui. NeoHome peut y lire
  l'avancement, pas y écrire.
- Désinstaller NeoHome coupe la surveillance.

## Le retour arrière

1. Le script note la version de départ, puis installe la nouvelle.
2. Il attend jusqu'à une minute que NeoHome réponde sur `/health`.
3. Sans réponse : il réinstalle la version de départ (le dépôt garde les dernières versions) et attend
   de nouveau. Il n'annonce « version précédente rétablie » que si elle répond vraiment ; sinon il
   annonce un échec et dit où regarder (`journalctl -u neohome`).

Compter trois à quatre minutes pour un retour arrière complet : l'installation d'une version qui ne
démarre pas attend d'abord deux minutes avant de rendre la main.

## Essayé automatiquement

À chaque fabrication des paquets (`.github/workflows/deb.yml`, « Essai 3 »), sur une vraie machine
avec systemd, avant toute publication :

- livré inerte : une demande déposée avant `--maj` ne déclenche rien ;
- après `--maj`, une demande déposée **par l'utilisateur `neohome`** met bien à jour vers la version suivante ;
- une version qui s'arrête au démarrage est remplacée par la précédente, et NeoHome répond de nouveau ;
- NeoHome ne peut pas écrire l'état du service root ;
- `--no-maj`, puis la désinstallation, coupent la surveillance.

L'essai tourne sur un PC (amd64). Reste à voir une fois sur un Raspberry Pi, plus lent : la maison d'essai d'abord,
pas La Grange.
