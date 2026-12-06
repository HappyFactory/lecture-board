# Build the Vite client and bundled Node server, then run the production image.
# The published tree ships source only (no prebuilt dist/).
FROM node:24-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.mts ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY --from=build /src/dist ./dist
ENV NODE_ENV=production \
    DATA_DIR=/data \
    CLIENT_DIR=/app/dist/client \
    PORT=3000 \
    MAX_UPLOAD_MB=500 \
    TRANSCODE=1 \
    NODE_OPTIONS=--max-old-space-size=256 \
    NODE_NO_WARNINGS=1
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "dist/server/server.mjs"]
