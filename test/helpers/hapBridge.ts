import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Accessory, Bridge, Categories, Characteristic, HAPStorage, MDNSAdvertiser, Service, uuid } from "hap-nodejs";

/**
 * Faux pont HomeKit pour les tests, tenu par hap-nodejs (l'implémentation de référence, celle de
 * Homebridge) : un pont et des volets, comme la passerelle iDiamant. Le client NeoHome lui parle
 * par le vrai protocole, sur une vraie connexion TCP.
 */
export interface FakeShutter {
  name: string;
  aid: () => number;
  position: () => number;
  target: () => number;
  /** Le volet bouge tout seul (commande murale) : il pousse sa nouvelle position. */
  moveTo(position: number): void;
}

export interface FakeBridge {
  id: string;
  pin: string;
  port: number;
  shutters: FakeShutter[];
  plug: { on: () => boolean };
  paired: () => boolean;
  stop(): Promise<void>;
}

let seq = 0;
// Le dossier de travail de hap-nodejs se choisit une seule fois par processus.
let storage: string | null = null;

export async function startFakeBridge(opts: { shutters?: string[]; pin?: string; slowMs?: number; readsAtEnd?: boolean } = {}): Promise<FakeBridge> {
  if (!storage) {
    storage = mkdtempSync(join(tmpdir(), "neohome-hap-"));
    HAPStorage.setCustomStoragePath(storage);
    process.once("exit", () => rmSync(storage!, { recursive: true, force: true }));
  }
  const n = ++seq;
  const id = `17:51:07:F4:${Math.floor(Math.random() * 256).toString(16).padStart(2, "0").toUpperCase()}:${(0x10 + (n % 200)).toString(16).toUpperCase()}`;
  const pin = opts.pin ?? "031-45-154";
  const bridge = new Bridge(`Passerelle test ${n}`, uuid.generate(`neohome:test:bridge:${n}:${Date.now()}`));
  bridge.getService(Service.AccessoryInformation)!.setCharacteristic(Characteristic.Manufacturer, "Bubendorff").setCharacteristic(Characteristic.Model, "iDiamant");

  const shutters = (opts.shutters ?? ["Volet salon", "Volet chambre"]).map((name, i): FakeShutter => {
    const acc = new Accessory(name, uuid.generate(`neohome:test:shutter:${n}:${i}`));
    acc.getService(Service.AccessoryInformation)!.setCharacteristic(Characteristic.Manufacturer, "Bubendorff").setCharacteristic(Characteristic.Model, "ID3 Solar").setCharacteristic(Characteristic.SerialNumber, `VR-${n}-${i}`);
    const svc = acc.addService(Service.WindowCovering, name);
    let position = 100;
    let target = 100;
    // readsAtEnd : comme l'iDiamant du 21, même une lecture répond la position de départ jusqu'à l'arrivée.
    let reported = 100;
    svc.getCharacteristic(Characteristic.CurrentPosition).onGet(() => (opts.readsAtEnd ? reported : position));
    svc.getCharacteristic(Characteristic.PositionState).onGet(() => Characteristic.PositionState.STOPPED);
    svc
      .getCharacteristic(Characteristic.TargetPosition)
      .onGet(() => target)
      .onSet((v) => {
        target = Number(v);
        if (opts.slowMs) {
          // Comme l'iDiamant pour la plupart des volets : il avance de 10 % à chaque pas, sans rien pousser,
          // et n'annonce que son arrivée. Seule une lecture voit où il en est.
          const step = () => {
            if (position === target) return ((reported = position), svc.updateCharacteristic(Characteristic.CurrentPosition, position));
            position = target > position ? Math.min(target, position + 10) : Math.max(target, position - 10);
            setTimeout(step, opts.slowMs);
          };
          setTimeout(step, opts.slowMs);
          return;
        }
        // Le moteur arrive à destination un instant plus tard et l'annonce de lui-même.
        setTimeout(() => {
          position = target;
          reported = position;
          svc.updateCharacteristic(Characteristic.CurrentPosition, position);
        }, 30);
      });
    bridge.addBridgedAccessory(acc);
    return {
      name,
      aid: () => acc.aid ?? 0,
      position: () => position,
      target: () => target,
      moveTo: (p) => {
        position = p;
        target = p;
        svc.updateCharacteristic(Characteristic.TargetPosition, p);
        svc.updateCharacteristic(Characteristic.CurrentPosition, p);
      },
    };
  });

  const plugAcc = new Accessory("Prise test", uuid.generate(`neohome:test:plug:${n}`));
  let on = false;
  plugAcc
    .addService(Service.Outlet, "Prise test")
    .getCharacteristic(Characteristic.On)
    .onGet(() => on)
    .onSet((v) => {
      on = Boolean(v);
    });
  bridge.addBridgedAccessory(plugAcc);

  await bridge.publish({ username: id, pincode: pin, category: Categories.BRIDGE, port: 0, bind: "127.0.0.1", advertiser: MDNSAdvertiser.BONJOUR });
  // Le port réel n'est connu qu'une fois le serveur à l'écoute.
  const port = await new Promise<number>((resolve, reject) => {
    const t0 = Date.now();
    const look = () => {
      const p = (bridge as unknown as { _server?: { getPort?: () => number; httpServer?: { tcpServer?: { address(): { port: number } | null } } } })._server;
      const found = p?.httpServer?.tcpServer?.address()?.port;
      if (found) return resolve(found);
      if (Date.now() - t0 > 5_000) return reject(new Error("le faux pont n'a pas démarré"));
      setTimeout(look, 20);
    };
    look();
  });

  return {
    id,
    pin,
    port,
    shutters,
    plug: { on: () => on },
    paired: () => Boolean((bridge as unknown as { _accessoryInfo?: { paired(): boolean } })._accessoryInfo?.paired()),
    stop: async () => {
      await bridge.unpublish();
      await bridge.destroy();
    },
  };
}
