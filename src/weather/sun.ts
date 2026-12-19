/**
 * Lever et coucher du soleil (algorithme NOAA simplifié, précision ~1 min sous nos latitudes).
 * `date` : n'importe quel instant du jour voulu (UTC) ; renvoie des instants en ms.
 */
export function sunTimes(date: number, lat: number, lon: number): { sunrise: number; sunset: number } | null {
  const rad = Math.PI / 180;
  const day = Math.floor(date / 864e5); // jours depuis 1970 (UTC)
  const n = Math.ceil(day + 2440588 - 2451545.0 + 0.0008 - 1e-9); // jour julien (midi) depuis J2000
  const jStar = n - lon / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lambda * rad);
  const decl = Math.asin(Math.sin(lambda * rad) * Math.sin(23.4397 * rad));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
  if (cosH < -1 || cosH > 1) return null; // jour ou nuit polaire
  const H = Math.acos(cosH) / rad;
  const toMs = (j: number) => (j - 2440587.5) * 864e5;
  return { sunrise: Math.round(toMs(jTransit - H / 360)), sunset: Math.round(toMs(jTransit + H / 360)) };
}
