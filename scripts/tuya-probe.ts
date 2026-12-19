/**
 * Sonde Tuya : ce que les appareils Tuya (LSC Smart Connect d'Action, Smart Life…) montrent
 * d'eux-mêmes sur le réseau de la maison, sans cloud et sans rien changer chez eux.
 *
 *   npx tsx scripts/tuya-probe.ts                 écoute 12 s et liste les appareils qui s'annoncent
 *   npx tsx scripts/tuya-probe.ts 30              pareil, pendant 30 s
 *   npx tsx scripts/tuya-probe.ts --ip 192.168.1.57 --id <identifiant> --key <clé locale> [--version 3.4]
 *                                                 lit l'état d'un appareil dont on a la clé
 *
 * La première forme n'a besoin d'aucune clé : elle donne l'identifiant, l'adresse et la version
 * de protocole de chaque appareil. À lancer sur une machine du même réseau Wi-Fi qu'eux.
 */
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { decodeAnnounce, solicitation, tuyaProfile, tuyaReadings, TuyaSession, TUYA_UDP_ENCRYPTED, TUYA_UDP_PLAIN, TUYA_UDP_SOLICIT, TUYA_VERSIONS, type TuyaAnnounce, type TuyaVersion } from "../src/wifi/tuya.js";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

async function listen(seconds: number): Promise<TuyaAnnounce[]> {
  const found = new Map<string, TuyaAnnounce>();
  const sockets = [TUYA_UDP_PLAIN, TUYA_UDP_ENCRYPTED, TUYA_UDP_SOLICIT].map((port) => {
    const s = createSocket({ type: "udp4", reuseAddr: true });
    s.on("message", (buf) => {
      const a = decodeAnnounce(buf);
      if (a && !found.has(a.id)) {
        found.set(a.id, a);
        console.log(`  trouvé : ${a.ip.padEnd(15)}  protocole ${a.version}  identifiant ${a.id}  modèle ${a.productKey ?? "?"}`);
      }
    });
    s.on("error", (e) => console.log(`  port ${port} indisponible (${e.message}) : un autre logiciel Tuya tourne peut-être sur cette machine`));
    s.bind(port, () => {
      if (port !== TUYA_UDP_SOLICIT) return;
      // Les appareils 3.5 récents ne s'annoncent plus : on les appelle sur chaque réseau de la machine.
      s.setBroadcast(true);
      for (const a of Object.values(networkInterfaces()).flatMap((l) => l ?? [])) {
        if (a.family !== "IPv4" || a.internal) continue;
        const ip = a.address.split(".").map(Number);
        const mask = a.netmask.split(".").map(Number);
        const broadcast = ip.map((o, i) => (o | (~mask[i]! & 0xff)) & 0xff).join(".");
        s.send(solicitation(a.address), TUYA_UDP_SOLICIT, broadcast, () => {});
      }
    });
    return s;
  });
  await new Promise((r) => setTimeout(r, seconds * 1000));
  for (const s of sockets) s.close();
  return [...found.values()];
}

async function read(ip: string, id: string, key: string, versions: readonly TuyaVersion[]) {
  for (const version of versions) {
    const session = new TuyaSession({ host: ip, id, key, version }, { heartbeatMs: 0, timeoutMs: 4_000 });
    try {
      const dps = await session.status();
      const profile = tuyaProfile(dps);
      console.log(`Protocole ${version} : l'appareil répond.`);
      console.log("  points de données :", JSON.stringify(dps));
      console.log(`  reconnu comme     : ${profile.kind === "plug" ? `prise${profile.metering ? " avec mesure" : ""}` : profile.kind === "light" ? "lumière" : "appareil inconnu"}`);
      console.log("  lectures NeoHome  :", JSON.stringify(tuyaReadings(profile, dps)));
      return;
    } catch (e) {
      console.log(`Protocole ${version} : ${(e as Error).message}`);
    } finally {
      session.close();
    }
  }
}

const ip = opt("ip");
if (ip) {
  const id = opt("id");
  const key = opt("key");
  const version = opt("version") as TuyaVersion | undefined;
  if (!id || !key) {
    console.error("Il faut --id et --key avec --ip.");
    process.exit(1);
  }
  await read(ip, id, key, version ? [version] : TUYA_VERSIONS);
} else {
  const seconds = Number(args[0]) > 0 ? Number(args[0]) : 12;
  console.log(`Écoute des annonces Tuya pendant ${seconds} s…`);
  const found = await listen(seconds);
  console.log(found.length ? `${found.length} appareil(s) Tuya sur ce réseau.` : "Aucun appareil Tuya ne s'est annoncé. Sont-ils bien sur le même Wi-Fi que cette machine ?");
}
