import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** La partie « clé Z-Wave et réglages » de deploy/install.sh, rejouée telle quelle sur un dossier d'essai. */
const script = readFileSync(new URL("../deploy/install.sh", import.meta.url), "utf8");
const cut = (from: string, to: string) => script.slice(script.indexOf(from), script.indexOf(to));
const PART = `set -euo pipefail\nok(){ :; }; info(){ :; }\n${cut("add_profile() {", "# Restauration d'une sauvegarde")}\n${cut("# 3. Clé Z-Wave", "# Lisibles par NeoHome")}`;

function machine() {
  const root = mkdtempSync(join(tmpdir(), "neohome-install-"));
  const dir = join(root, "neohome");
  const serial = join(root, "serial");
  mkdirSync(join(dir, "zwave"), { recursive: true });
  mkdirSync(serial);
  writeFileSync(join(dir, "zwave", "settings.json"), "{}");
  const read = (f: string) => readFileSync(join(dir, f), "utf8");
  return {
    dir,
    brancher: () => writeFileSync(join(serial, "usb-Zooz_800_Z-Wave_Stick-if00"), ""),
    installer: () => {
      const r = spawnSync("bash", ["-c", PART], { encoding: "utf8", env: { ...process.env, DIR: dir, SRC: "", REPO_RAW: "", NEOHOME_SERIAL_DIR: serial } });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    },
    read,
  };
}

describe.skipIf(process.platform !== "linux")("installation Docker : clé Z-Wave ajoutée après coup", () => {
  it("relancer install.sh active le Z-Wave et crée les clés de sécurité, une seule fois", () => {
    const m = machine();
    m.installer();
    expect(m.read(".env")).toContain("ZWAVE_MODE=none");
    expect(m.read(".env.zwave")).toBe("");

    m.brancher();
    m.installer();
    expect(m.read(".env")).toMatch(/^ZWAVE_MODE=direct$/m);
    expect(m.read(".env.compose")).toMatch(/^COMPOSE_PROFILES=zwave$/m);
    const keys = m.read(".env.zwave");
    expect(keys).toMatch(/^KEY_S2_Authenticated=[0-9A-F]{32}$/m);

    m.installer();
    expect(m.read(".env.zwave")).toBe(keys); // sinon les appareils sécurisés seraient perdus
  });

  it("ne touche pas à un autre mode choisi", () => {
    const m = machine();
    m.installer();
    writeFileSync(join(m.dir, ".env"), "ZWAVE_MODE=mqtt\n");
    m.brancher();
    m.installer();
    expect(m.read(".env")).toBe("ZWAVE_MODE=mqtt\n");
  });
});
