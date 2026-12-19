# NeoHome — image multi-arch (linux/amd64, linux/arm64 : Raspberry Pi 4/5, mini-PC…)

# 1. Interface web
FROM node:22-bookworm-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN npm ci || npm install
COPY web/ ./
RUN npm run build

# 2. Serveur
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN npm ci || npm install
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# 3. Image finale
FROM node:22-bookworm-slim
# Version du code affichée dans Santé : docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD)
ARG GIT_SHA=""
ENV NODE_ENV=production GIT_SHA=$GIT_SHA
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=web /web/dist ./web/dist
# connexions.json : les connexions fournies d'office (client Google Drive, clé Dropbox), s'il a été écrit avant
# la construction (scripts/connexions.mjs). L'étoile : son absence n'empêche pas de construire l'image.
COPY package.json connexions.json* ./
# Pas de config/ : ce sont les réglages d'une maison précise. Elle est montée en volume (docker-compose).
# Catalogue du matériel compatible (fabriqué par scripts/build-catalog.ts)
COPY catalog ./catalog
COPY public ./public
# Appli Android TV (déposée par la CI dans downloads/ ; servie sur /downloads/neohome-tv.apk pour l'installateur)
COPY downloads ./web/dist/downloads
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.HTTP_PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
