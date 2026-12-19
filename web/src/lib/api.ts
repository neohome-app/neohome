import { lang, tr, trServer } from "./i18n";

/** Appels à l'API NeoHome. Une réponse 401 renvoie vers la connexion. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

/**
 * Le serveur parle français : les textes qu'il envoie pour être affichés (noms des mesures, états,
 * messages) passent par le dictionnaire à l'arrivée. Les noms donnés par la famille (maisons,
 * pièces, appareils) sont sous `name` et ne sont jamais touchés.
 */
const SHOWN = new Set(["label", "text", "title", "message", "body", "hint", "help", "detail", "details", "description", "summary", "sub", "unitLabel", "what", "note", "reason", "advice", "tip", "error", "verdict", "headline", "why", "kindLabel", "groupLabel", "statusLabel", "stateLabel", "modeLabel", "explain", "explanation", "msg", "action", "security"]);
export function localize(v: unknown, key = ""): unknown {
  if (typeof v === "string") return SHOWN.has(key) || key.endsWith("Label") ? trServer(v) : v;
  if (Array.isArray(v)) return v.map((x) => localize(x, key === "details" || key === "notes" || key === "lines" || key === "capabilities" ? "text" : ""));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = k === "states" && x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).map(([a, b]) => [a, typeof b === "string" ? trServer(b) : b])) : localize(x, k);
    return out;
  }
  return v;
}

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(tr("NeoHome ne répond pas. Vérifie que le serveur est allumé."), 0);
  }
  if (res.status === 401 && !url.startsWith("/api/auth")) onUnauthorized();
  const raw = res.status === 204 ? null : await res.json().catch(() => null);
  const data = lang === "fr" ? raw : localize(raw);
  if (!res.ok) {
    const d = data as { error?: string; details?: string[] } | null;
    throw new ApiError(d?.error ? d.error + (d.details ? ` (${d.details.join(", ")})` : "") : tr("Erreur {status}", { status: res.status }), res.status);
  }
  return data as T;
}

export const get = <T>(url: string) => api<T>("GET", url);
export const post = <T>(url: string, body: unknown = {}) => api<T>("POST", url, body);
export const put = <T>(url: string, body: unknown) => api<T>("PUT", url, body);
export const patch = <T>(url: string, body: unknown) => api<T>("PATCH", url, body);
export const del = <T>(url: string) => api<T>("DELETE", url);
