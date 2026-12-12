# The full image has python3/make/g++, needed if better-sqlite3 has to compile from source.
FROM node:22-bookworm AS build
# Version shown in the app; the release workflow passes it from the Git tag.
ARG APP_VERSION=""
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
# Fingerprint of the Android app's signing key (public, not a secret). The release workflow passes it so
# /.well-known/assetlinks.json names the right key; ANDROID_CERT_SHA256 in the compose file overrides it.
ARG ANDROID_CERT_SHA256=""
ENV NODE_ENV=production DATA_DIR=/data PORT=8080 ANDROID_CERT_SHA256=$ANDROID_CERT_SHA256
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/decks ./decks
COPY package.json ./
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8080/auth/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
