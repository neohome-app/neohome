import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * deploy/update.sh (installation Docker) joué sur une maison fictive, avec un faux Docker : une image est un nom
 * dans `images/`, un conteneur un nom dans `conteneurs/`. Une image « ko » ne répond jamais.
 */
const SCRIPT = fileURLToPath(new URL("../deploy/update.sh", import.meta.url));

const FAKE_DOCKER = `#!/usr/bin/env bash
set -u
S="$FAKE"; key() { echo "$1" | tr '/:' '__'; }
case "$1" in
  inspect)
    c="\${@: -1}"; [ "$2" = -f ] && f="$3" || f="$4"; [ "$2" = -f ] || c="$2"
    [ -f "$S/conteneurs/$c" ] || exit 1
    case "$f" in
      '{{.Image}}') cat "$S/conteneurs/$c" ;;
      '{{.Config.Image}}') echo exemple/neohome:latest ;;
      '{{.State.Status}}') cat "$S/etat" ;;
    esac ;;
  image) [ "$2" = prune ] && exit 0; cat "$S/images/$(key "\${@: -1}")" ;;
  tag) src="$2"; [ -f "$S/images/$(key "$2")" ] && src="$(cat "$S/images/$(key "$2")")"; echo "$src" >"$S/images/$(key "$3")" ;;
  pause) echo paused >"$S/etat" ;;
  unpause) echo running >"$S/etat" ;;
  compose)
    case " $* " in
      *" pull "*) [ -f "$S/hors-ligne" ] && exit 1; cp "$S/publiee" "$S/images/$(key exemple/neohome:latest)" ;;
      *" stop "*) echo exited >"$S/etat" ;;
      *" up "*)
        cp "$S/images/$(key exemple/neohome:latest)" "$S/conteneurs/neohome"; echo running >"$S/etat"
        echo "ouvert par $(cat "$S/conteneurs/neohome")" >>data/neohome.db
        echo "journal de $(cat "$S/conteneurs/neohome")" >data/neohome.db-wal ;;
    esac ;;
esac
`;
const FAKE_CURL = `#!/usr/bin/env bash
echo "$*" >>"$FAKE/curl"
! grep -q ko "$FAKE/conteneurs/neohome"
`;

function maison(compose = "") {
  const root = mkdtempSync(join(tmpdir(), "neohome-maj-"));
  const fake = join(root, "fake");
  const bin = join(root, "bin");
  const dir = join(root, "neohome");
  for (const d of [join(fake, "images"), join(fake, "conteneurs"), bin, join(dir, "data"), join(dir, "backups")]) mkdirSync(d, { recursive: true });
  const exe = (name: string, text: string) => {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  };
  exe("docker", FAKE_DOCKER);
  exe("curl", FAKE_CURL);
  exe("sleep", "#!/bin/sh\n");
  copyFileSync(SCRIPT, join(dir, "update.sh"));
  writeFileSync(join(dir, ".env"), "");
  writeFileSync(join(dir, ".env.compose"), compose);
  writeFileSync(join(dir, "data", "neohome.db"), "base de v1\n");
  writeFileSync(join(fake, "conteneurs", "neohome"), "v1\n");
  writeFileSync(join(fake, "images", "exemple_neohome_latest"), "v1\n");
  writeFileSync(join(fake, "etat"), "running\n");
  const read = (p: string) => readFileSync(p, "utf8").trim();
  return {
    dir,
    fake,
    publier: (v: string) => writeFileSync(join(fake, "publiee"), `${v}\n`),
    maj: (env: Record<string, string> = {}) =>
      spawnSync("bash", ["update.sh"], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: fake, NEOHOME_WAIT_TRIES: "2", ...env } }),
    tourne: () => read(join(fake, "conteneurs", "neohome")),
    etat: () => read(join(fake, "etat")),
    base: () => read(join(dir, "data", "neohome.db")),
  };
}

describe.skipIf(process.platform === "win32")("mise à jour Docker (deploy/update.sh)", () => {
  it("nouvelle version saine : installée", () => {
    const m = maison();
    m.publier("v2");
    const r = m.maj();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(m.tourne()).toBe("v2");
  });

  it("nouvelle version en panne : l'ancienne image et l'ancienne base reviennent, sans le journal de la nouvelle", () => {
    const m = maison();
    m.publier("v2ko");
    const r = m.maj();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("La version précédente tourne de nouveau");
    expect(m.tourne()).toBe("v1");
    expect(m.etat()).toBe("running");
    expect(m.base()).not.toContain("v2ko");
    expect(readFileSync(join(m.dir, "data", "neohome.db-wal"), "utf8")).not.toContain("v2ko");
  });

  it("la version en panne n'est pas réessayée le dimanche suivant ; la suivante est installée", () => {
    const m = maison();
    m.publier("v2ko");
    m.maj();
    const again = m.maj();
    expect(again.status).toBe(0);
    expect(m.tourne()).toBe("v1");
    expect(m.base()).not.toContain("v2ko");
    expect(m.maj({ RETRY: "1" }).status).toBe(1); // demandé exprès : réessayée, et retour arrière
    expect(m.tourne()).toBe("v1");
    m.publier("v3");
    expect(m.maj().status).toBe(0);
    expect(m.tourne()).toBe("v3");
  });

  it("vérifie le port choisi dans .env.compose", () => {
    const m = maison("NEOHOME_PORT=8099\n");
    m.publier("v2");
    expect(m.maj().status).toBe(0);
    expect(readFileSync(join(m.fake, "curl"), "utf8")).toContain("http://127.0.0.1:8099/health");
  });

  it("sans Internet, ou sauvegarde impossible : rien ne change et NeoHome n'est pas laissé figé", () => {
    const m = maison();
    writeFileSync(join(m.fake, "hors-ligne"), "");
    expect(m.maj().status).toBe(1);
    expect([m.tourne(), m.etat()]).toEqual(["v1", "running"]);

    const n = maison();
    n.publier("v2");
    n.maj(); // crée une première sauvegarde
    n.publier("v3");
    // tar échoue : disque plein, par exemple
    writeFileSync(join(n.dir, "..", "bin", "tar"), "#!/bin/sh\nexit 2\n");
    chmodSync(join(n.dir, "..", "bin", "tar"), 0o755);
    expect(n.maj().status).toBe(1);
    expect([n.tourne(), n.etat()]).toEqual(["v2", "running"]);
    expect(readFileSync(join(n.fake, "images", "exemple_neohome_latest"), "utf8").trim()).toBe("v2");
    expect(existsSync(join(n.dir, "data", "last-backup.json"))).toBe(true);
  });
});
