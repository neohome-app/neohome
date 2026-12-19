import html, os, sys, subprocess
sys.path.insert(0, os.path.dirname(__file__))
from contenu import T

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = "/home/claude/neohome/web/node_modules/@fontsource"
LOGO = open("/home/claude/neohome/web/public/favicon.svg").read()

CSS = f"""
@font-face {{ font-family: Sora; font-weight: 700; src: url(file://{FONTS}/sora/files/sora-latin-700-normal.woff2); }}
@font-face {{ font-family: Sora; font-weight: 800; src: url(file://{FONTS}/sora/files/sora-latin-800-normal.woff2); }}
@font-face {{ font-family: Sora; font-weight: 600; src: url(file://{FONTS}/sora/files/sora-latin-600-normal.woff2); }}
@font-face {{ font-family: Figtree; font-weight: 400; src: url(file://{FONTS}/figtree/files/figtree-latin-400-normal.woff2); }}
@font-face {{ font-family: Figtree; font-weight: 400; src: url(file://{FONTS}/figtree/files/figtree-latin-ext-400-normal.woff2); unicode-range: U+0100-024F, U+1E00-1EFF, U+20A0-20CF; }}
@font-face {{ font-family: Figtree; font-weight: 600; src: url(file://{FONTS}/figtree/files/figtree-latin-600-normal.woff2); }}
@font-face {{ font-family: Figtree; font-weight: 700; src: url(file://{FONTS}/figtree/files/figtree-latin-700-normal.woff2); }}
@page {{ size: A4; margin: 20mm 18mm 20mm 18mm; }}
@page :first {{ margin: 0; }}
* {{ box-sizing: border-box; }}
html {{ -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
body {{ margin: 0; font-family: Figtree, sans-serif; font-size: 11pt; line-height: 1.55; color: #1b2430; }}
.cover {{ height: 297mm; width: 210mm; background: radial-gradient(120% 80% at 15% 10%, #4a2312 0%, #1b2430 45%, #0f141b 100%); color: #f3f5f8; padding: 30mm 24mm; display: flex; flex-direction: column; page-break-after: always; }}
.cover .logo svg {{ width: 26mm; height: 26mm; }}
.cover .brand {{ font-family: Sora; font-weight: 800; font-size: 40pt; letter-spacing: -0.02em; margin-top: 14mm; }}
.cover h1 {{ font-family: Sora; font-weight: 700; font-size: 24pt; color: #ff6b2c; margin: 2mm 0 8mm; }}
.cover .sub {{ font-size: 15pt; color: #c9d1db; max-width: 140mm; }}
.cover .shot {{ margin-top: auto; border-radius: 4mm; overflow: hidden; box-shadow: 0 6mm 18mm rgba(0,0,0,.5); }}
.cover .shot img {{ width: 100%; display: block; }}
.cover .ed {{ margin-top: 8mm; color: #8a96a6; font-size: 10pt; }}
.toc {{ page-break-after: always; }}
.toc h2 {{ margin-top: 0; }}
.toc ol {{ list-style: none; padding: 0; counter-reset: s; }}
.toc li {{ counter-increment: s; padding: 3.2mm 0; border-bottom: 0.3mm solid #e3e7ec; font-size: 13pt; display: flex; gap: 6mm; }}
.toc li::before {{ content: counter(s, decimal-leading-zero); font-family: Sora; font-weight: 700; color: #ff6b2c; width: 10mm; }}
section {{ page-break-before: always; }}
section.first {{ page-break-before: avoid; }}
h2 {{ font-family: Sora; font-weight: 700; font-size: 21pt; letter-spacing: -0.01em; margin: 0 0 6mm; display: flex; align-items: baseline; gap: 4mm; }}
h2 .n {{ color: #ff6b2c; font-size: 13pt; }}
h3 {{ font-family: Sora; font-weight: 600; font-size: 13pt; margin: 7mm 0 2mm; page-break-after: avoid; }}
p {{ margin: 0 0 3.5mm; }}
code {{ font-family: "DejaVu Sans Mono", monospace; font-size: 9pt; background: #f1f3f6; border-radius: 1mm; padding: 0.3mm 1.2mm; white-space: nowrap; }}
pre {{ font-family: "DejaVu Sans Mono", monospace; font-size: 9.5pt; background: #1b2430; color: #f3f5f8; border-radius: 2.5mm; padding: 4mm 5mm; margin: 0 0 4mm; white-space: pre-wrap; word-break: break-all; page-break-inside: avoid; }}
pre::before {{ content: "$ "; color: #ff6b2c; }}
ol.steps {{ list-style: none; padding: 0; counter-reset: st; margin: 0 0 4mm; }}
ol.steps li {{ counter-increment: st; position: relative; padding: 0 0 3mm 11mm; }}
ol.steps li::before {{ content: counter(st); position: absolute; left: 0; top: 0.2mm; width: 7mm; height: 7mm; border-radius: 50%; background: #ff6b2c; color: #fff; font-family: Sora; font-weight: 700; font-size: 9.5pt; display: flex; align-items: center; justify-content: center; }}
table {{ width: 100%; border-collapse: collapse; margin: 0 0 4mm; font-size: 10pt; page-break-inside: avoid; }}
th {{ text-align: left; font-family: Sora; font-weight: 600; font-size: 9pt; text-transform: uppercase; letter-spacing: .04em; color: #5d6b7c; border-bottom: 0.5mm solid #1b2430; padding: 2mm 2.5mm; }}
td {{ vertical-align: top; border-bottom: 0.3mm solid #e3e7ec; padding: 2.4mm 2.5mm; }}
td:first-child {{ font-weight: 600; width: 32%; }}
td code {{ white-space: normal; word-break: break-all; }}
.note {{ border-left: 1.2mm solid #ff6b2c; background: #fff4ee; border-radius: 0 2mm 2mm 0; padding: 3mm 4.5mm; margin: 0 0 4mm; font-size: 10pt; page-break-inside: avoid; }}
figure {{ margin: 2mm 0 5mm; page-break-inside: avoid; }}
figure img {{ width: 100%; border-radius: 2.5mm; display: block; box-shadow: 0 1mm 4mm rgba(15,20,27,.25); }}
figure.phone {{ float: right; width: 38mm; margin: 0 0 3mm 6mm; }} figure.phone img {{ width: 38mm; border-radius: 5mm; }} section::after {{ content: ""; display: block; clear: both; }}
figure.narrow img {{ width: 120mm; margin: 0 auto; }} figure.mid img {{ width: 140mm; margin: 0 auto; }}
figcaption {{ font-size: 9pt; color: #5d6b7c; text-align: center; margin-top: 2mm; }}
"""

def block(b, lang):
    k = b[0]
    if k == "p": return f"<p>{b[1]}</p>"
    if k == "h3": return f"<h3>{b[1]}</h3>"
    if k == "note": return f'<div class="note">{b[1]}</div>'
    if k == "code": return f"<pre>{html.escape(b[1])}</pre>"
    if k == "list": return "<ul>" + "".join(f"<li>{x}</li>" for x in b[1]) + "</ul>"
    if k == "steps": return '<ol class="steps">' + "".join(f"<li>{x}</li>" for x in b[1]) + "</ol>"
    if k == "table":
        head = "" if not any(b[1]) else "<thead><tr>" + "".join(f"<th>{h}</th>" for h in b[1]) + "</tr></thead>"
        return f"<table>{head}<tbody>" + "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in b[2]) + "</tbody></table>"
    if k in ("img", "imgphone"):
        cls = "phone" if k == "imgphone" else ("narrow" if b[1] == "setupc" else "mid" if b[1] in ("add", "home") else "")
        return f'<figure class="{cls}"><img src="file://{HERE}/img/{b[1]}-{lang}.jpg"><figcaption>{b[2]}</figcaption></figure>'
    raise ValueError(k)

def page(lang):
    t = T[lang]
    secs = t["sections"]
    out = [f'<!doctype html><html lang="{lang}"><head><meta charset="utf-8"><title>NeoHome — {t["title"]}</title><style>{CSS}</style></head><body>']
    out.append(f'<div class="cover"><div class="logo">{LOGO}</div><div class="brand">NeoHome</div><h1>{t["title"]}</h1><div class="sub">{t["subtitle"]}</div>'
               f'<div class="shot"><img src="file://{HERE}/img/home-{lang}.jpg"></div><div class="ed">{t["edition"]}</div></div>')
    out.append(f'<div class="toc"><h2>{t["toc"]}</h2><ol>' + "".join(f"<li>{s[0]}</li>" for s in secs) + "</ol></div>")
    for i, (title, blocks) in enumerate(secs, 1):
        out.append(f'<section><h2><span class="n">{i:02d}</span>{title}</h2>' + "".join(block(b, lang) for b in blocks) + "</section>")
    out.append("</body></html>")
    return "".join(out)

for lang in ("fr", "en", "de"):
    open(f"{HERE}/manuel-{lang}.html", "w").write(page(lang))
