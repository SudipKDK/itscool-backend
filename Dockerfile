# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json prisma7.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate --config prisma7.config.ts && npm run build && npm prune --omit=dev \
    # typescript survives the prune as @prisma/client's optional peer; its native compiler is a Go binary the scan flags.
    && rm -rf node_modules/typescript node_modules/@typescript node_modules/.bin/tsc node_modules/.bin/tsserver

FROM node:24-alpine
# The server only needs node; the bundled package managers carry their own CVEs (npm's tar/glob/minimatch).
# apk upgrade: base image tags lag behind Alpine security fixes (openssl, busybox, musl, zlib).
RUN apk upgrade --no-cache && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./
# PDF fonts, loaded from ../../assets relative to dist/utils.
COPY --chown=node:node assets ./assets
# Schema, migrations and config for `prisma migrate deploy` (the prisma CLI is a production dependency).
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node prisma7.config.ts ./
# npm is removed above, so put package binaries on PATH: docker run <image> prisma migrate deploy --config prisma7.config.ts
ENV PATH=/app/node_modules/.bin:$PATH
USER node
EXPOSE 5005
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT:-5005}/healthz || exit 1
# Configuration comes from the environment (no .env baked into the image).
CMD ["node", "dist/server.js"]
