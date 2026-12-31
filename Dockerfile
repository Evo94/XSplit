# syntax=docker/dockerline:1
# ---- Build stage: compila web app + server ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm run build:server && npm prune --omit=dev

# ---- Runtime stage: solo file necessari, utente non-root ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3001
RUN addgroup -S xsplit && adduser -S xsplit -G xsplit
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
RUN mkdir -p /app/data && chown -R xsplit:xsplit /app/data
USER xsplit
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:3001/api/health || exit 1
CMD ["node", "dist-server/server/index.js"]
