#!/usr/bin/env bash
# NeoHome — fabrique les deux paquets Debian (.deb) : Raspberry Pi OS, Debian et Ubuntu, sans Docker.
#
#   deploy/debian/build.sh arm64     Raspberry Pi 3, 4, 5 et Zero 2 en 64 bits
#   deploy/debian/build.sh armhf     Raspberry Pi OS 32 bits
#   deploy/debian/build.sh amd64     PC et mini-PC
#
# À lancer après :  npm ci ; npm run build ; (cd web ; npm ci ; npm run build)
# Le paquet se fabrique sur n'importe quelle machine Linux : rien n'est compilé, les modules
# natifs (SQLite, port série) sont pris précompilés pour l'architecture visée.
#
# Deux paquets, pour qu'une mise à jour ne réécrive pas 400 Mo et 30 000 fichiers sur la carte SD à chaque fois :
#
# neohome (7 Mo, change à chaque version) :
#   /opt/neohome/app        le serveur NeoHome et l'appli web (dist, web/dist, catalog, public)
#   /opt/neohome/zwave/config.cjs   réglages du pilote Z-Wave
#   /usr/sbin/neohome-setup réglage de l'installation (clé Z-Wave, démarrage), relançable
#   /opt/neohome/bin/neohome-update   mise à jour avec retour arrière (lancée par neohome-update.service)
#   quatre services systemd : neohome, neohome-zwave, neohome-zigbee, neohome-matter
#
# neohome-socle (400 Mo, ne change que si une dépendance change) :
#   /opt/neohome/node               Node.js (même version que celle qui fabrique le paquet)
#   /opt/neohome/app/node_modules   les modules du serveur
#   /opt/neohome/zwave              pilote de la clé Z-Wave (Z-Wave JS et son serveur)
#   /opt/neohome/zigbee             pilote de la clé Zigbee (Zigbee2MQTT ; serveur MQTT : paquet mosquitto)
#   /opt/neohome/matter             contrôleur Matter (matter-server, projet matter.js)
#
# Sur la machine : réglages dans /etc/neohome, données dans /var/lib/neohome.
set -euo pipefail

ARCH="${1:-arm64}"
case "$ARCH" in
  arm64) CPU=arm64 NODE_PKG=node-linux-arm64 ELF="ARM aarch64" ;;
  armhf) CPU=arm NODE_PKG=node-linux-armv7l ELF="ARM, EABI5" ;;
  amd64) CPU=x64 NODE_PKG=node-linux-x64 ELF="x86-64" ;;
  *) echo "Architecture inconnue : $ARCH (arm64, armhf ou amd64)" >&2; exit 2 ;;
esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STAGE="$HERE/stage/$ARCH"
OUT="$HERE/out"
NODE_VERSION="${NODE_VERSION:-$(node -p process.versions.node)}"
SHA="${GIT_SHA:-$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo "")}"
BASE_VERSION="$(node -p "require('$ROOT/package.json').version")"
# 0.1.0+20261128.012c787 : la date fait qu'un paquet plus récent remplace toujours le précédent.
VERSION="${NEOHOME_DEB_VERSION:-$BASE_VERSION+$(date -u +%Y%m%d%H%M)${SHA:+.$SHA}}"


# Version du socle : elle ne dépend que de ce qui le compose (les fichiers de dépendances, et deploy/debian/SOCLE
# qu'on retouche quand la recette change). Même contenu → même version → apt ne le retélécharge pas.
# La date du dernier commit qui a touché ces fichiers passe devant : un socle plus récent remplace toujours l'ancien.
SOCLE_FILES=(package-lock.json deploy/debian/zwave/package.json deploy/debian/zwave/package-lock.json deploy/debian/zigbee/package.json deploy/debian/zigbee/package-lock.json deploy/debian/matter/package.json deploy/debian/matter/package-lock.json deploy/debian/SOCLE)
if [ -n "${NEOHOME_SOCLE_VERSION:-}" ]; then
  SOCLE_VERSION="$NEOHOME_SOCLE_VERSION"
else
  if [ "$(git -C "$ROOT" rev-parse --is-shallow-repository 2>/dev/null)" != false ]; then
    echo "Il faut l'historique git complet pour dater le socle (actions/checkout : fetch-depth: 0), ou NEOHOME_SOCLE_VERSION." >&2
    exit 1
  fi
  SOCLE_DATE="$(TZ=UTC git -C "$ROOT" log -1 --format=%cd --date=format-local:%Y%m%d%H%M -- "${SOCLE_FILES[@]}")"
  SOCLE_HASH="$(cd "$ROOT" && cat "${SOCLE_FILES[@]}" | sha256sum | cut -c1-8)"
  [ -n "$SOCLE_DATE" ] || { echo "Impossible de dater le socle." >&2; exit 1; }
  SOCLE_VERSION="$SOCLE_DATE.$SOCLE_HASH"
fi
# Les paquets d'avant la séparation contenaient tout : le socle reprend leurs fichiers.
SPLIT_VERSION="0.1.0+202612091312"

step() { printf '\033[1m%s\033[0m\n' "$*"; }
[ -f "$ROOT/dist/index.js" ] || { echo "dist/ manque : npm ci && npm run build" >&2; exit 1; }
[ -f "$ROOT/web/dist/index.html" ] || { echo "web/dist/ manque : (cd web && npm ci && npm run build)" >&2; exit 1; }
# Un paquet fait sur d'anciennes compilations ressemble en tout point à un paquet neuf : on refuse de le fabriquer.
stale() { [ -n "$(find "$1" -type f -newer "$2" -print -quit)" ]; }
if stale "$ROOT/src" "$ROOT/dist/index.js"; then echo "dist/ est plus ancien que src/ : relance npm run build" >&2; exit 1; fi
if stale "$ROOT/web/src" "$ROOT/web/dist/index.html"; then echo "web/dist/ est plus ancien que web/src/ : relance (cd web && npm run build)" >&2; exit 1; fi

SOCLE="$HERE/stage/$ARCH-socle"
rm -rf "$STAGE" "$SOCLE"
mkdir -p "$STAGE/DEBIAN" "$SOCLE/DEBIAN" "$OUT"

step "NeoHome : serveur et appli web"
APP="$STAGE/opt/neohome/app"
mkdir -p "$APP/web"
cp -r "$ROOT/dist" "$ROOT/catalog" "$ROOT/public" "$APP/"
cp -r "$ROOT/web/dist" "$APP/web/dist"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$APP/"
# La version du paquet, lisible par l'appli : sans elle, NeoHome ne sait pas s'il est en retard sur son rayon.
printf '%s\n' "$VERSION" >"$APP/VERSION"
# Les connexions fournies d'office (client Google Drive, clé Dropbox), si la fabrication les a reçues : scripts/connexions.mjs
if [ -f "$ROOT/connexions.json" ]; then install -m 644 "$ROOT/connexions.json" "$APP/connexions.json"; fi
find "$APP/dist" -name '*.map' -delete
# Appli Android TV embarquée (servie sur /downloads/), si elle a été récupérée : la forme « appli »
# (neohome-tv-app.apk, sans toucher à l'écran d'accueil) et la forme « box » (neohome-tv.apk)
for apk in neohome-tv-app.apk neohome-tv.apk; do
  if [ -f "$ROOT/downloads/$apk" ]; then
    mkdir -p "$APP/web/dist/downloads"
    cp "$ROOT/downloads/$apk" "$APP/web/dist/downloads/"
  fi
done
(cd "$APP" && npm ci --omit=dev --ignore-scripts --os=linux --cpu="$CPU" --no-audit --no-fund --loglevel=error)
# SQLite précompilé pour l'architecture visée et la version de Node embarquée
(cd "$APP/node_modules/better-sqlite3" && rm -rf build && ../.bin/prebuild-install --platform=linux --arch="$CPU" --runtime=node --target="$NODE_VERSION")
rm -rf "$APP/node_modules/better-sqlite3/deps" "$APP/node_modules/better-sqlite3/src"

step "Node.js $NODE_VERSION ($ARCH)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
(cd "$TMP" && npm pack --silent "$NODE_PKG@$NODE_VERSION" >/dev/null && tar xzf ./*.tgz)
install -D -m 755 "$TMP/package/bin/node" "$STAGE/opt/neohome/node/bin/node"
install -D -m 644 "$TMP/package/LICENSE" "$STAGE/usr/share/doc/neohome-socle/LICENSE.nodejs"

step "Pilote Z-Wave (Z-Wave JS)"
ZW="$STAGE/opt/neohome/zwave"
mkdir -p "$ZW"
cp "$HERE/zwave/package.json" "$HERE/zwave/package-lock.json" "$HERE/zwave/config.cjs" "$ZW/"
(cd "$ZW" && npm ci --omit=dev --ignore-scripts --os=linux --cpu="$CPU" --no-audit --no-fund --loglevel=error)
# Port série : on ne garde que le module de l'architecture visée
find "$ZW/node_modules/@serialport/bindings-cpp/prebuilds" -mindepth 1 -maxdepth 1 ! -name "linux-$CPU" -exec rm -rf {} +

step "Pilote Zigbee (Zigbee2MQTT)"
ZB="$STAGE/opt/neohome/zigbee"
mkdir -p "$ZB"
cp "$HERE/zigbee/package.json" "$HERE/zigbee/package-lock.json" "$ZB/"
(cd "$ZB" && npm ci --omit=dev --ignore-scripts --os=linux --cpu="$CPU" --no-audit --no-fund --loglevel=error)
find "$ZB/node_modules/@serialport/bindings-cpp/prebuilds" -mindepth 1 -maxdepth 1 ! -name "linux-$CPU" -exec rm -rf {} +
# Interfaces web de Zigbee2MQTT : NeoHome a la sienne, elles restent coupées.
rm -rf "$ZB/node_modules/zigbee2mqtt-frontend" "$ZB/node_modules/zigbee2mqtt-windfront"
[ -f "$ZB/node_modules/zigbee2mqtt/dist/.hash" ] || { echo "Zigbee2MQTT sans dist/ : il voudrait se recompiler sur la machine." >&2; exit 1; }

step "Contrôleur Matter (matter-server)"
MT="$STAGE/opt/neohome/matter"
mkdir -p "$MT"
cp "$HERE/matter/package.json" "$HERE/matter/package-lock.json" "$MT/"
(cd "$MT" && npm ci --omit=dev --ignore-scripts --os=linux --cpu="$CPU" --no-audit --no-fund --loglevel=error)
# Modules natifs (Bluetooth, USB, port série) : seulement ceux de l'architecture visée.
find "$MT/node_modules" -type d -path "*/prebuilds/*" -prune ! -name "linux-$CPU" -exec rm -rf {} +
# Sources TypeScript, déclarations et cartes de débogage : inutiles à l'exécution.
find "$MT/node_modules" -type f \( -name "*.map" -o -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" \) -delete
for d in "$MT"/node_modules/@matter/* "$MT"/node_modules/@matter-server/* "$MT/node_modules/matter-server"; do rm -rf "$d/src"; done
[ -f "$MT/node_modules/matter-server/dist/esm/bin.js" ] || { echo "matter-server sans dist/esm/bin.js" >&2; exit 1; }

step "Allègement : ce qui ne sert pas à l'exécution"
# Cartes de débogage et déclarations TypeScript : un quart des fichiers du paquet, que chaque mise à jour
# réécrivait sur la carte SD pour rien. Les licences et le code ne sont pas touchés.
BEFORE="$(find "$STAGE/opt" -type f | wc -l)"
for d in "$APP/node_modules" "$ZW/node_modules" "$ZB/node_modules" "$MT/node_modules"; do
  find "$d" -type f \( -name "*.map" -o -name "*.d.ts" -o -name "*.d.mts" -o -name "*.d.cts" -o -name "*.tsbuildinfo" \) -delete
  find "$d" -depth -type d -empty -delete
done
echo "  $BEFORE → $(find "$STAGE/opt" -type f | wc -l) fichiers"
# Garde-fous : le code que les services lancent est toujours là.
for f in "$APP/node_modules/fastify/fastify.js" "$ZW/node_modules/.bin/zwave-server" "$ZB/node_modules/zigbee2mqtt/index.js" "$MT/node_modules/matter-server/dist/esm/bin.js"; do
  [ -e "$f" ] || { echo "Allègement trop large : ${f#"$STAGE"} a disparu." >&2; exit 1; }
done

step "Vérification des modules natifs"
BAD=0
while IFS= read -r f; do
  case "$f" in *musl*) rm -f "$f"; continue ;; esac
  if ! file -b "$f" | grep -q "$ELF"; then echo "  mauvaise architecture : ${f#"$STAGE"} → $(file -b "$f" | cut -c1-60)"; BAD=1; fi
done < <(find "$STAGE/opt" -name '*.node'; echo "$STAGE/opt/neohome/node/bin/node")
[ "$BAD" = 0 ] || { echo "Des modules ne sont pas pour $ARCH." >&2; exit 1; }
[ -f "$APP/node_modules/better-sqlite3/build/Release/better_sqlite3.node" ] || { echo "SQLite précompilé introuvable pour $ARCH." >&2; exit 1; }

step "Services et scripts"
install -D -m 644 "$HERE/neohome.service" "$STAGE/usr/lib/systemd/system/neohome.service"
install -D -m 644 "$HERE/neohome-zwave.service" "$STAGE/usr/lib/systemd/system/neohome-zwave.service"
install -D -m 644 "$HERE/neohome-zigbee.service" "$STAGE/usr/lib/systemd/system/neohome-zigbee.service"
install -D -m 644 "$HERE/neohome-matter.service" "$STAGE/usr/lib/systemd/system/neohome-matter.service"
sed -i "s/@GIT_SHA@/$SHA/" "$STAGE/usr/lib/systemd/system/neohome.service"
install -D -m 755 "$HERE/neohome-setup" "$STAGE/usr/sbin/neohome-setup"
# Bouton « Mettre à jour » : livré inerte (aucun droit, rien d'activé). C'est  sudo neohome-setup --maj  qui l'active.
install -D -m 755 "$HERE/../update/neohome-update" "$STAGE/opt/neohome/bin/neohome-update"
# Pose l'appli NeoHome sur une box Android TV du réseau : sudo bash /opt/neohome/tv.sh
install -D -m 755 "$HERE/../tv.sh" "$STAGE/opt/neohome/tv.sh"
install -D -m 644 "$HERE/../update/neohome-update.service" "$STAGE/usr/lib/systemd/system/neohome-update.service"
install -D -m 644 "$HERE/../update/neohome-update.path" "$STAGE/usr/lib/systemd/system/neohome-update.path"
mkdir -p "$STAGE/usr/share/doc/neohome"
cat >"$STAGE/usr/share/doc/neohome/copyright" <<EOT
NeoHome $VERSION — Neovation. Tous droits réservés.

Les logiciels libres dont NeoHome a besoin sont dans le paquet neohome-socle (voir son fichier copyright).
EOT
cat >"$STAGE/usr/share/doc/neohome-socle/copyright" <<EOT
Socle de NeoHome $SOCLE_VERSION — rassemblé par Neovation.

Ce paquet ne contient que des logiciels libres, chacun sous sa licence :
 - Node.js (licence dans LICENSE.nodejs) ;
 - Z-Wave JS et son serveur (MIT / Apache-2.0), dans /opt/neohome/zwave/node_modules ;
 - Zigbee2MQTT (GPL-3.0), non modifié, dans /opt/neohome/zigbee/node_modules ; ses sources :
   https://github.com/Koenkk/zigbee2mqtt (version indiquée dans son package.json) ;
 - matter-server et matter.js (Apache-2.0), dans /opt/neohome/matter/node_modules ;
 - les modules npm de /opt/neohome/app/node_modules, chacun avec son fichier de licence.
EOT

step "Séparation : le socle d'un côté, NeoHome de l'autre"
# Tout ce qui ne change pas d'une version de NeoHome à l'autre passe dans le socle.
move() { mkdir -p "$SOCLE/$(dirname "$1")" && mv "$STAGE/$1" "$SOCLE/$1"; }
move opt/neohome/node
move opt/neohome/app/node_modules
move opt/neohome/zigbee
move opt/neohome/matter
move opt/neohome/zwave
move usr/share/doc/neohome-socle
# Les réglages du pilote Z-Wave sont à nous : ils suivent NeoHome.
mkdir -p "$STAGE/opt/neohome/zwave"
mv "$SOCLE/opt/neohome/zwave/config.cjs" "$STAGE/opt/neohome/zwave/config.cjs"
[ ! -e "$STAGE/opt/neohome/app/node_modules" ] && [ -f "$STAGE/opt/neohome/app/dist/index.js" ] || { echo "Séparation ratée." >&2; exit 1; }

cat >"$STAGE/DEBIAN/control" <<EOT
Package: neohome
Version: $VERSION
Architecture: $ARCH
Maintainer: Neovation <https://neohome.fr>
Section: misc
Priority: optional
Depends: neohome-socle (>= $SOCLE_VERSION), adduser, systemd
Recommends: ffmpeg, mosquitto
Suggests: bluez
Installed-Size: $(du -sk "$STAGE" | cut -f1)
Homepage: https://neohome.fr
Description: Domotique NeoHome (appli web, chauffage, automatismes)
 NeoHome pilote la maison depuis une appli web : chauffage pièce par pièce,
 prises, lumières, scénarios, suivi de l'énergie. Tout tourne sur la machine,
 sans cloud.
 .
 Node.js, les pilotes des clés Z-Wave et Zigbee et le contrôleur Matter viennent
 du paquet neohome-socle, installé avec celui-ci. L'appli web est sur le port 8080 ;
 les clés branchées sont détectées à l'installation (sudo neohome-setup pour les
 redétecter ; sudo neohome-setup --matter pour activer Matter).
EOT
cat >"$SOCLE/DEBIAN/control" <<EOT
Package: neohome-socle
Version: $SOCLE_VERSION
Architecture: $ARCH
Maintainer: Neovation <https://neohome.fr>
Section: misc
Priority: optional
Depends: libc6 (>= 2.29), libstdc++6
Replaces: neohome (<< $SPLIT_VERSION)
Breaks: neohome (<< $SPLIT_VERSION)
Installed-Size: $(du -sk "$SOCLE" | cut -f1)
Homepage: https://neohome.fr
Description: Socle de NeoHome (Node.js, pilotes Z-Wave, Zigbee et Matter)
 Ce que NeoHome utilise sans le modifier : Node.js, les modules du serveur, les
 pilotes des clés Z-Wave (Z-Wave JS) et Zigbee (Zigbee2MQTT) et le contrôleur
 Matter (matter-server). Séparé de NeoHome pour qu'une mise à jour de NeoHome
 ne réécrive pas ces 400 Mo : ce paquet ne change que quand une dépendance change.
EOT

# Le socle change rarement, mais quand il change, les pilotes doivent repartir sur le nouveau code.
cat >"$SOCLE/DEBIAN/prerm" <<'EOT'
#!/bin/sh
set -e
if [ -d /run/systemd/system ]; then
  systemctl stop neohome.service neohome-zwave.service neohome-zigbee.service neohome-matter.service 2>/dev/null || true
fi
EOT
cat >"$SOCLE/DEBIAN/postinst" <<'EOT'
#!/bin/sh
set -e
# Mise à jour du socle (pas une première installation : là, c'est le paquet neohome qui règle et démarre tout).
if [ "$1" = configure ] && [ -n "$2" ] && [ -d /run/systemd/system ]; then
  for s in neohome-zwave neohome-zigbee neohome-matter neohome; do
    if systemctl is-enabled --quiet "$s.service" 2>/dev/null; then systemctl start "$s.service" || true; fi
  done
fi
EOT
chmod 755 "$SOCLE/DEBIAN/prerm" "$SOCLE/DEBIAN/postinst"

cat >"$STAGE/DEBIAN/postinst" <<'EOT'
#!/bin/sh
set -e
if [ "$1" = configure ]; then
  getent group neohome >/dev/null || addgroup --system neohome >/dev/null
  getent passwd neohome >/dev/null || adduser --system --ingroup neohome --home /var/lib/neohome --no-create-home --gecos NeoHome neohome >/dev/null
  # Passage à neohome.fr (18/12/2026) : le dépôt a changé de nom. Même dépôt, même clé de signature.
  # Les machines installées avant suivent toutes seules ; leur rayon (stable ou test) ne change pas.
  SRC=/etc/apt/sources.list.d/neohome.list
  if [ -f "$SRC" ] && grep -q 'apt\.neovation\.fr' "$SRC"; then
    sed -i 's#https://apt\.neovation\.fr#https://apt.neohome.fr#g' "$SRC" || echo "NeoHome : source apt non mise à jour ($SRC)"
  fi
  # Un réglage raté ne doit pas laisser le paquet à moitié installé : on le signale, sans bloquer.
  /usr/sbin/neohome-setup --postinst || echo "NeoHome : réglage incomplet, relance  sudo neohome-setup"
fi
EOT
cat >"$STAGE/DEBIAN/prerm" <<'EOT'
#!/bin/sh
set -e
if [ -d /run/systemd/system ]; then
  if [ "$1" = upgrade ]; then
    # Nouvelle version de NeoHome : les pilotes Z-Wave, Zigbee et Matter n'ont pas changé, ils continuent de tourner.
    systemctl stop neohome.service 2>/dev/null || true
  else
    systemctl stop neohome.service neohome-zwave.service neohome-zigbee.service neohome-matter.service 2>/dev/null || true
    if [ "$1" = remove ]; then systemctl disable neohome.service neohome-zwave.service neohome-zigbee.service neohome-matter.service >/dev/null 2>&1 || true; fi
    # Désinstallation : plus rien ne doit pouvoir déclencher une mise à jour. (À la mise à jour, on n'y touche pas :
    # c'est justement le service de mise à jour qui est en train de tourner.)
    systemctl disable --now neohome-update.path >/dev/null 2>&1 || true
  fi
fi
EOT
cat >"$STAGE/DEBIAN/postrm" <<'EOT'
#!/bin/sh
set -e
[ -d /run/systemd/system ] && systemctl daemon-reload || true
# « apt purge » efface aussi les réglages, les clés Z-Wave et les données ; « apt remove » les garde.
if [ "$1" = purge ]; then
  rm -rf /etc/neohome /var/lib/neohome /var/lib/neohome-update
  getent passwd neohome >/dev/null && deluser --system neohome >/dev/null 2>&1 || true
  getent group neohome >/dev/null && delgroup --system neohome >/dev/null 2>&1 || true
fi
EOT
chmod 755 "$STAGE/DEBIAN/postinst" "$STAGE/DEBIAN/prerm" "$STAGE/DEBIAN/postrm"

step "Paquets"
DEB="$OUT/neohome_${VERSION}_${ARCH}.deb"
SOCLE_DEB="$OUT/neohome-socle_${SOCLE_VERSION}_${ARCH}.deb"
dpkg-deb --root-owner-group -Zxz --build "$STAGE" "$DEB" >/dev/null
dpkg-deb --root-owner-group -Zxz --build "$SOCLE" "$SOCLE_DEB" >/dev/null
ls -lh "$DEB" "$SOCLE_DEB" | awk '{print "  " $9 "  " $5}'
