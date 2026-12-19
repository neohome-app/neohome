import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store/db.js";

/**
 * Photos de la maison, envoyées depuis l'iPhone ou le site, affichées en diaporama en fond d'écran
 * de la box TV. Les fichiers sont rangés à côté de la base (data/photos), la liste dans le store.
 * L'appli redimensionne avant l'envoi (≈ 2560 px, JPEG) : ici on vérifie seulement le format et la taille.
 */
export interface Photo {
  id: string;
  ext: "jpg" | "png" | "webp";
  bytes: number;
  at: number;
  by: string | null;
}

export interface SlideshowSettings {
  /** Diaporama sur la box (sinon le ciel du moment). */
  enabled: boolean;
  /** Secondes par photo. */
  interval: number;
  /** Ordre au hasard plutôt que du plus récent au plus ancien. */
  shuffle: boolean;
}

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
export const MAX_PHOTOS = 500;
const DEFAULTS: SlideshowSettings = { enabled: true, interval: 20, shuffle: true };

/** Format d'après les premiers octets (on ne se fie pas au nom ni au type annoncé). */
export function sniff(b: Buffer): Photo["ext"] | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

export const MIME: Record<Photo["ext"], string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

export class PhotoService {
  constructor(
    private readonly store: Store,
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {}

  list(): Photo[] {
    return this.store.extra<Photo[]>("photos")?.value ?? [];
  }

  private save(list: Photo[]) {
    this.store.setExtra("photos", list, this.now());
  }

  settings(): SlideshowSettings {
    return { ...DEFAULTS, ...this.store.setting<Partial<SlideshowSettings>>("photos.slideshow", {}) };
  }

  setSettings(p: Partial<SlideshowSettings>): SlideshowSettings {
    const s = { ...this.settings(), ...p };
    s.interval = Math.min(600, Math.max(5, Math.round(s.interval)));
    this.store.setSetting("photos.slideshow", s);
    return s;
  }

  add(data: Buffer, by: string | null): Photo {
    if (data.length > MAX_PHOTO_BYTES) throw Object.assign(new Error("Photo trop lourde (15 Mo au plus)"), { code: 413 });
    const ext = sniff(data);
    if (!ext) throw Object.assign(new Error("Format non pris en charge : JPEG, PNG ou WebP"), { code: 415 });
    const list = this.list();
    if (list.length >= MAX_PHOTOS) throw Object.assign(new Error(`${MAX_PHOTOS} photos au plus : retire d'abord les anciennes`), { code: 409 });
    mkdirSync(this.dir, { recursive: true });
    const photo: Photo = { id: randomBytes(9).toString("base64url"), ext, bytes: data.length, at: this.now(), by };
    const file = this.file(photo);
    writeFileSync(`${file}.tmp`, data);
    renameSync(`${file}.tmp`, file);
    this.save([photo, ...list]);
    return photo;
  }

  get(id: string): { photo: Photo; data: Buffer } | null {
    const photo = this.list().find((p) => p.id === id);
    if (!photo) return null;
    const file = this.file(photo);
    if (!existsSync(file)) return null;
    return { photo, data: readFileSync(file) };
  }

  remove(id: string): boolean {
    const list = this.list();
    const photo = list.find((p) => p.id === id);
    if (!photo) return false;
    try {
      unlinkSync(this.file(photo));
    } catch {
      /* déjà parti */
    }
    this.save(list.filter((p) => p.id !== id));
    return true;
  }

  /** Place occupée sur le disque. */
  totalBytes(): number {
    return this.list().reduce((n, p) => {
      try {
        return n + statSync(this.file(p)).size;
      } catch {
        return n;
      }
    }, 0);
  }

  private file(p: Photo) {
    if (!/^[A-Za-z0-9_-]+$/.test(p.id)) throw new Error("Identifiant de photo invalide");
    return join(this.dir, `${p.id}.${p.ext}`);
  }
}
