# Manuel d'installation (FR / EN / DE)

- `contenu.py` : le texte des trois langues.
- `caps.cjs` : prend les captures (aperçu sur le port 5179, NeoHome neuf sur 3998) dans `img/`.
- `build.py` puis `node pdf.cjs` : fabriquent le HTML puis les PDF (Chromium), à assembler couverture + corps avec pypdf.

Les PDF publiés sont dans `site/manuel/`. Le site de présentation (neohome.fr) se fabrique avec `python3 site/src/build.py` : voir `deploy/site/README.md`.
