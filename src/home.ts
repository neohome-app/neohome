import type { Device, Registry } from "./devices.js";
import { DeviceRepo } from "./registry/repo.js";
import type { Store } from "./store/db.js";

/**
 * La maison : réglages du site (YAML) + appareils (en base).
 * Au premier démarrage, les appareils du YAML sont importés ; ensuite la base fait foi
 * et le YAML ne sert plus qu'aux réglages du site et à l'export.
 */
export interface Home extends Registry {
  readonly repo: DeviceRepo;
}

export function openHome(fromYaml: Registry, store: Store): Home {
  const repo = new DeviceRepo(store.db);
  if (repo.isEmpty()) repo.importDevices(fromYaml.devices);
  return {
    site: fromYaml.site,
    repo,
    get devices(): Device[] {
      return repo.list();
    },
  };
}
