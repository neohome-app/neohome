import { tr } from "./i18n.js";
/** Niveaux et pièces : le rangement de la maison, partagé par l'accueil et les réglages. */

export interface Level<R> {
  /** Nom du niveau ; vide pour les pièces qui n'en ont pas. */
  name: string;
  rooms: R[];
}

/** Les niveaux dans l'ordre choisi, chacun avec ses pièces (dans l'ordre reçu) ; les pièces sans niveau à la fin. */
export function levels<R extends { floor: string | null }>(rooms: R[], floors: string[] | undefined): Level<R>[] {
  const names = [...(floors ?? [])];
  // Un serveur plus ancien ne donne pas la liste : on la retrouve sur les pièces.
  for (const r of rooms) if (r.floor && !names.includes(r.floor)) names.push(r.floor);
  const out: Level<R>[] = names.map((name) => ({ name, rooms: rooms.filter((r) => r.floor === name) }));
  const loose = rooms.filter((r) => !r.floor);
  if (loose.length) out.push({ name: "", rooms: loose });
  return out;
}

/** Ce que montre l'accueil : ni les pièces sans appareil, ni les niveaux qui n'ont alors plus rien à montrer. */
export function furnished<R extends { devices: number }>(all: Level<R>[]): Level<R>[] {
  return all.map((l) => ({ ...l, rooms: l.rooms.filter((r) => r.devices > 0) })).filter((l) => l.rooms.length);
}

/**
 * Range `items` selon `order` (identifiants). Ce qui n'y figure pas garde sa place : seules les cases
 * des éléments cités sont redistribuées (un niveau masqué ne part pas en fin de liste parce qu'on a rangé les autres).
 */
export function arranged<T>(items: T[], order: string[] | null | undefined, id: (t: T) => string): T[] {
  if (!order) return items;
  const by = new Map(items.map((t) => [id(t), t]));
  const queue = [...new Set(order)].map((k) => by.get(k)).filter((t): t is T => t !== undefined);
  const cited = new Set(queue.map(id));
  let i = 0;
  return items.map((t) => (cited.has(id(t)) ? queue[i++]! : t));
}

/** Propositions de noms pour un nouveau niveau, sans ceux qui existent déjà. */
export function levelIdeas(existing: string[]): string[] {
  const has = new Set(existing.map((n) => n.toLocaleLowerCase("fr")));
  return [tr("Sous-sol"), tr("Rez-de-chaussée"), tr("1er étage"), tr("2e étage"), tr("Combles"), tr("Extérieur")].filter((n) => !has.has(n.toLocaleLowerCase("fr")));
}

/** Une pièce dans une liste de choix : « Buanderie · Sous-sol », pour ne pas confondre deux chambres. */
export const roomLabel = (r: { name: string; floor?: string | null }) => (r.floor ? `${r.name} · ${r.floor}` : r.name);

/**
 * Nombre de colonnes pour que `n` blocs remplissent des lignes équilibrées : autant de colonnes que la largeur
 * le permet (`min` par bloc), mais pas de dernière ligne orpheline — 4 blocs sur une page à 3 colonnes font 2 + 2,
 * 5 blocs font 3 + 2. Les blocs de la dernière ligne s'élargissent ensuite pour finir le rectangle.
 */
export function balancedColumns(n: number, width: number, min: number, gap: number): number {
  if (n <= 0 || width <= 0) return 1;
  const max = Math.max(1, Math.floor((width + gap) / (min + gap)));
  const rows = Math.ceil(n / max);
  return Math.max(1, Math.ceil(n / rows));
}
