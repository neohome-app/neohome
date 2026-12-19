import type { Device } from "../../devices.js";
import type { Store } from "../../store/db.js";

/**
 * Mode démonstration : remplit 3 jours d'historique crédible (températures qui suivent
 * les consignes, cycles de la chaudière comme ceux relevés à La Grange, météo d'automne
 * en moyenne montagne) pour que les graphiques aient quelque chose à montrer.
 */
export function seedDemoHistory(store: Store, devices: Device[], now = Date.now()) {
  const already = (store.db.prepare("SELECT COUNT(*) AS n FROM history").get() as { n: number }).n;
  if (already > 50) return 0;
  const H = 3600e3;
  const start = now - 72 * H;
  let n = 0;
  const outside: Array<[number, number]> = [];
  for (let t = start; t <= now; t += 20 * 60e3) {
    const hour = new Date(t).getHours() + new Date(t).getMinutes() / 60;
    outside.push([t, Math.round((6.5 + 4.5 * Math.sin(((hour - 9) / 24) * 2 * Math.PI) + Math.sin(t / 7e6)) * 10) / 10]);
  }
  n += store.insertHistory("outside", "temperature", outside);
  store.upsertReading("outside", "temperature", outside.at(-1)![1], outside.at(-1)![0], "demo");
  store.setExtra("outside", { temperature: outside.at(-1)![1], humidity: 82, apparent: outside.at(-1)![1] - 2, code: 3, isDay: true, wind: 14, source: "démo" }, now);

  const heaters = devices.filter((d) => d.kind === "trv");
  heaters.forEach((d, i) => {
    const temps: Array<[number, number]> = [];
    const sps: Array<[number, number]> = [];
    let temp = 15 + i;
    for (let t = start; t <= now; t += 10 * 60e3) {
      const hour = new Date(t).getHours();
      const sp = d.room === "sous-sol" ? 16 : hour >= 6 && hour < 22 ? 19 : 16;
      if (!sps.length || sps.at(-1)![1] !== sp) sps.push([t, sp]);
      temp += (sp + 0.3 - temp) * 0.08 + (Math.random() - 0.5) * 0.15 - (hour >= 22 || hour < 6 ? 0.05 : 0);
      temps.push([t, Math.round(temp * 10) / 10]);
    }
    n += store.insertHistory(d.id, "temperature", temps) + store.insertHistory(d.id, "setpoint", sps);
  });

  const plug = devices.find((d) => d.kind === "boiler-plug");
  if (plug) {
    const pts: Array<[number, number]> = [];
    const burner: Array<[number, number]> = [];
    for (let t = start; t <= now; ) {
      const hour = new Date(t).getHours();
      const demand = hour >= 5 && hour < 23;
      if (demand) {
        pts.push([t, 380 + Math.round(Math.random() * 180)]);
        burner.push([t, 1]);
        pts.push([t + 60e3, 203 + Math.round(Math.random() * 8)]);
        pts.push([t + (3 + Math.random() * 1.5) * 60e3, 61 + Math.round(Math.random() * 6)]);
        burner.push([t + 4 * 60e3, 0]);
        t += (6.5 + Math.random() * 2) * 60e3;
      } else {
        pts.push([t, 62 + Math.round(Math.random() * 5)]);
        t += 30 * 60e3;
      }
    }
    n += store.insertHistory(plug.id, "powerW", pts.filter(([t]) => t <= now)) + store.insertHistory("boiler", "burnerOn", burner.filter(([t]) => t <= now));
    store.upsertReading(plug.id, "on", true, now, "demo");
  }
  return n;
}
