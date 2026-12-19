import { hostname, networkInterfaces } from "node:os";

/**
 * Le nom `neohome.local` sur le réseau de la maison.
 *
 * Le site et les manuels disent « ouvre http://neohome.local:8080 ». Ça ne marchait que si la machine
 * s'appelait « neohome » : un Raspberry Pi nommé autrement (vu en essai le 18/12, un Pi nommé autrement)
 * répondait à `<nom-du-pi>.local`, et `neohome.local` restait introuvable. NeoHome annonce donc lui-même ce
 * nom en mDNS (Bonjour / Avahi), avec un service web `_http._tcp` qui le rend aussi visible dans les
 * listes d'appareils. Le nom propre de la machine continue de marcher à côté.
 *
 * Réglage : `LOCAL_NAME` (« neohome » par défaut ; « non » pour ne rien annoncer).
 */

/** Le nom à annoncer, sans `.local`, en minuscules ; null s'il ne faut rien annoncer. */
export function nameToAnnounce(setting: string | undefined, machine: string): string | null {
  const raw = (setting ?? "neohome").trim().toLowerCase().replace(/\.local\.?$/, "");
  if (!raw || ["0", "false", "non", "no", "off"].includes(raw)) return null;
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(raw)) return null;
  // La machine porte déjà ce nom : Avahi l'annonce, une seconde réponse ne ferait que du bruit.
  if (machine.trim().toLowerCase().replace(/\.local\.?$/, "") === raw) return null;
  return raw;
}

/** Les adresses IPv4 de la maison (sans la boucle locale ni les ponts Docker), triées : de quoi voir qu'elles ont changé. */
export function lanAddresses(ifaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  const out = new Set<string>();
  for (const [name, list] of Object.entries(ifaces)) {
    if (/^(docker|br-|veth|virbr|lo)/.test(name)) continue;
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.add(a.address);
  }
  return [...out].sort();
}

export interface LocalNameOptions {
  name: string;
  port: number;
  log: { info: (msg: string) => void; warn: (msg: string) => void };
  /** Toutes les combien de millisecondes revoir les adresses (une box qui en donne une nouvelle). */
  checkMs?: number;
}

/**
 * Annonce `<name>.local` et le service web, puis revoit les adresses chaque minute : si elles changent,
 * l'annonce est refaite. Rend de quoi tout arrêter (à l'extinction de NeoHome).
 */
export async function announceLocalName(opts: LocalNameOptions): Promise<() => Promise<void>> {
  const { Bonjour } = await import("bonjour-service");
  const host = `${opts.name}.local`;
  let bonjour: InstanceType<typeof Bonjour> | null = null;
  let seen = "";

  const publish = () => {
    const addrs = lanAddresses();
    const key = addrs.join(",");
    if (key === seen && bonjour) return;
    if (bonjour) bonjour.destroy();
    seen = key;
    if (!addrs.length) {
      bonjour = null;
      return;
    }
    bonjour = new Bonjour(undefined, (err: unknown) => opts.log.warn(`Annonce de ${host} : ${String(err)}`));
    // probe: false : deux NeoHome sur le même réseau répondent tous les deux, plutôt que l'un se taise.
    bonjour.publish({ name: "NeoHome", type: "http", port: opts.port, host, probe: false, disableIPv6: true, txt: { path: "/" } });
    opts.log.info(`Annoncé sur le réseau : http://${host}:${opts.port} (${addrs.join(", ")})`);
  };

  publish();
  const timer = setInterval(publish, opts.checkMs ?? 60_000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    const b = bonjour;
    bonjour = null;
    if (b) await new Promise<void>((resolve) => b.unpublishAll(() => (b.destroy(), resolve())));
  };
}

/** Le nom de la machine, pour `nameToAnnounce`. */
export const machineName = (): string => hostname();
