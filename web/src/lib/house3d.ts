/*
 * Plan 3D d'une maison, en volumes (un niveau).
 *
 * Le plan n'est pas dans l'appli : chaque maison peut avoir le sien, dans le fichier house3d.json
 * posé à côté de ses réglages (voir HOUSE3D_FILE). Le serveur le sert sur /api/house3d ; sans
 * fichier, la page « Maison 3D » n'apparaît pas.
 *
 * Repère, en mètres, vu de dessus : x le long de la façade, y vers l'intérieur de la maison.
 * Vu de dessus avec x vers la droite, y monte (repère direct) ; dans la scène 3D, z = −y.
 * « out » : côté où l'épaisseur du mur est posée, à droite ou à gauche en allant de a vers b.
 */

export type OpeningKind = "window" | "door" | "french" | "front" | "gap";
export interface Opening {
  /** Début et fin le long du mur, depuis son point a. */
  from: number;
  to: number;
  sill: number;
  top: number;
  kind: OpeningKind;
  label?: string;
}
export interface Wall {
  a: [number, number];
  b: [number, number];
  /** Épaisseur, posée du côté « out » (gauche ou droite du segment a → b). */
  thick: number;
  out: "left" | "right";
  exterior?: boolean;
  openings?: Opening[];
  height?: number;
}
export interface Zone {
  /** Pièce NeoHome à laquelle la zone appartient (couleur = température de la pièce). */
  room: string;
  name: string;
  poly: Array<[number, number]>;
  floor: "lino" | "parquet" | "parquet-dark";
  /** Où poser l'étiquette. */
  label?: [number, number];
}
export interface Block {
  kind: "chimney" | "beam" | "column" | "radiator" | "step";
  /** Boîte : x0, y0, x1, y1, bas, haut. */
  box: [number, number, number, number, number, number];
  device?: string;
}
export interface Floor {
  name: string;
  height: number;
  zones: Zone[];
  walls: Wall[];
  blocks: Block[];
  /** Cotes affichées, avec leur origine. */
  notes: Array<{ what: string; value: string; source: "mesure" | "photo" | "croquis" }>;
}
