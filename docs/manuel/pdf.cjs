const { chromium } = require("playwright");
const fs = require("fs");
const footers = { fr: "NeoHome · Manuel d'installation", en: "NeoHome · Installation guide", de: "NeoHome · Installationsanleitung" };
(async () => {
  const b = await chromium.launch();
  for (const lang of ["fr", "en", "de"]) {
    const p = await b.newPage();
    const src = fs.readFileSync(`${__dirname}/manuel-${lang}.html`, "utf8");
    const cover = src.replace(/<div class="toc">[\s\S]*<\/body>/, "</body>");
    const body = src.replace("@page :first { margin: 0; }", "").replace(/<div class="cover">[\s\S]*?<div class="ed">[^<]*<\/div><\/div>/, "");
    fs.writeFileSync(`${__dirname}/_c.html`, cover); fs.writeFileSync(`${__dirname}/_b.html`, body);
    await p.goto(`file://${__dirname}/_c.html`); await p.waitForTimeout(500);
    await p.pdf({ path: `${__dirname}/_c-${lang}.pdf`, format: "A4", printBackground: true, pageRanges: "1" });
    await p.goto(`file://${__dirname}/_b.html`); await p.waitForTimeout(500);
    await p.pdf({ path: `${__dirname}/_b-${lang}.pdf`, format: "A4", printBackground: true, displayHeaderFooter: true, headerTemplate: "<span></span>",
      footerTemplate: `<div style="width:100%;font-family:sans-serif;font-size:8px;color:#8a96a6;padding:0 18mm;display:flex;justify-content:space-between"><span>${footers[lang]}</span><span><span class="pageNumber"></span></span></div>`,
      margin: { top: "20mm", bottom: "20mm", left: "18mm", right: "18mm" } });
    await p.close();
  }
  await b.close();
})();
