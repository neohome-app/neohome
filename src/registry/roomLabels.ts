/**
 * Noms de pièces lisibles même quand deux pièces portent le même nom (deux « Salle de bains ») :
 * on ajoute l'étage (« Salle de bains · 1er étage ») ; même étage ou sans étage, un numéro (« Salle de bains 2 »).
 */
export function roomLabels(rooms: Array<{ id: string; name: string; floor: string | null; sort?: number }>): Map<string, string> {
  const out = new Map<string, string>();
  const byName = new Map<string, typeof rooms>();
  for (const r of rooms) {
    const k = r.name.trim().toLocaleLowerCase("fr");
    byName.set(k, [...(byName.get(k) ?? []), r]);
  }
  for (const same of byName.values()) {
    if (same.length === 1) {
      out.set(same[0]!.id, same[0]!.name);
      continue;
    }
    const floors = new Set(same.map((r) => r.floor ?? ""));
    const byFloor = floors.size === same.length && !floors.has("");
    const ordered = [...same].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.id.localeCompare(b.id));
    ordered.forEach((r, i) => out.set(r.id, byFloor ? `${r.name} · ${r.floor}` : i === 0 ? r.name : `${r.name} ${i + 1}`));
  }
  return out;
}
