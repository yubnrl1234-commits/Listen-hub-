# Multi-stage build for the Node adapter. The image holds the build output,
# the runtime dependencies and the live-check script; nothing else.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.cloudflare.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
LABEL org.opencontainers.image.source="https://github.com/yubnrl1234-commits/Listen-hub-"
LABEL org.opencontainers.image.licenses="GPL-3.0-only"
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8788 \
    HOST=0.0.0.0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY scripts/live-check.mjs ./scripts/live-check.mjs
USER node
EXPOSE 8788
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8788/healthz').then(r=>r.json()).then(j=>process.exit(j&&j.ok===true?0:1),()=>process.exit(1))"
CMD ["node", "dist/adapters/node/server.js"]
