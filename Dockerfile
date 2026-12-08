# dnaie Notes in a container (built from this repository). SPDX-License-Identifier: Apache-2.0
# Code by JustSimplyDnaie (https://dnaie.com).  docker compose up -d   then: docker compose logs  (for the setup link)
FROM node:24-alpine
RUN apk add --no-cache git tini
WORKDIR /opt/dnaie-notes/current
COPY src/package.json src/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src/ ./
RUN mkdir -p /data /vault && chown node:node /data /vault
ENV NODE_ENV=production NOTES_DATA=/data NOTES_VAULT=/vault NOTES_INSTALL=docker NOTES_LISTEN_HOST=0.0.0.0 NOTES_PORT=8137
USER node
EXPOSE 8137
VOLUME ["/data", "/vault"]
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8137/healthz >/dev/null || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
# Exit code 75 means "restart with new settings": the restart policy brings it back.
CMD ["node", "--disable-warning=ExperimentalWarning", "server.mjs"]
