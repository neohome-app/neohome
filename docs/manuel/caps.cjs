const { chromium } = require("playwright");
const shots = [
  ["setup", "http://127.0.0.1:3998/", 1100, 760],
  ["home", "http://127.0.0.1:5179/#/", 1100, 760],
  ["add", "http://127.0.0.1:5179/#/ajouter", 1100, 760],
  ["network", "http://127.0.0.1:5179/#/reseau", 1100, 760],
  ["settings", "http://127.0.0.1:5179/#/reglages", 1100, 760],
  ["boiler", "http://127.0.0.1:5179/#/appareils/plug-chaudiere", 1100, 760],
  ["phone", "http://127.0.0.1:5179/#/", 390, 844],
];
(async () => {
  const b = await chromium.launch();
  for (const [lang, loc] of [["fr", "fr-FR"], ["en", "en-GB"], ["de", "de-DE"]]) {
    for (const [name, url, w, h] of shots) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: "dark", serviceWorkers: "block", locale: loc, timezoneId: "Europe/Paris" });
      await ctx.addInitScript((l) => { try { localStorage.setItem("neohome.lang", l); } catch {} }, lang);
      const p = await ctx.newPage();
      await p.goto(url); await p.waitForTimeout(name === "home" || name === "phone" ? 4000 : 2500);
      await p.screenshot({ path: `img/${name}-${lang}.jpg`, type: "jpeg", quality: 85 });
      await ctx.close();
    }
  }
  await b.close();
})();
