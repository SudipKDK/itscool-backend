# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json prisma7.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate --config prisma7.config.ts && npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./
# PDF fonts, loaded from ../../assets relative to dist/utils.
COPY --chown=node:node assets ./assets
USER node
EXPOSE 5005
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT:-5005}/healthz || exit 1
# Configuration comes from the environment (no .env baked into the image).
CMD ["node", "dist/server.js"]
