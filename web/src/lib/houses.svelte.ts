import { get, put } from "./api";

/** Une autre maison NeoHome de ce compte : son nom et l'adresse où elle s'ouvre. */
export interface SavedHouse {
  name: string;
  url: string;
}

/** Mes maisons : gardées sur le serveur avec le compte, donc les mêmes sur tous mes écrans. */
export const houses = $state<{ list: SavedHouse[]; loaded: boolean }>({ list: [], loaded: false });

export async function loadHouses(): Promise<void> {
  try {
    houses.list = (await get<{ houses: SavedHouse[] }>("/api/me/houses")).houses;
  } catch {
    /* compte qui n'y a pas droit (invité), ou serveur plus ancien : pas de liste */
  }
  houses.loaded = true;
}

export async function saveHouses(list: SavedHouse[]): Promise<void> {
  houses.list = (await put<{ houses: SavedHouse[] }>("/api/me/houses", { houses: list })).houses;
}

/** « maison.neohome.fr », « 192.168.1.20:8080 » : ce qu'on montre sous le nom. */
export function houseHost(url: string): string {
  try {
    const u = new URL(url);
    return u.host + (u.pathname.length > 1 ? "/…" : "");
  } catch {
    return url;
  }
}
